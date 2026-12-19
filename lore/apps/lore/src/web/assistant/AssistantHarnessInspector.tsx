import {
  Badge,
  Button,
  cn,
  PaneTabs,
  textLinkUnderlineClassName,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type {
  AssistantSessionResource,
  ChatMessageResource,
} from "@lore/chat/schemas";
import { repositoryLinks } from "@lore/core/schemas";
import {
  currentProjectAtom,
  formatReference,
  InlineTypedReferences,
  type InspectorReference,
  InspectorReferencePane,
  InspectorSection,
  isPlainLeftClick,
  parseTypedReference,
} from "@lore/core/web";
import { AlephaContext } from "alepha/react";
import {
  FileText,
  FolderGit2,
  GitPullRequest,
  PanelRightClose,
  Paperclip,
  Pencil,
  RefreshCw,
} from "lucide-react";
import { Fragment, type ReactNode, useContext, useMemo, useState } from "react";

import { collectTouchedFiles } from "./assistantTouchedFiles.ts";

export interface AssistantHarnessInspectorProps {
  /**
   * Optional project ID enabling `InlineTypedReferences` hover preview cards
   * on touched Lore items (#Q5665). Falls back to compact inline styled links
   * when omitted.
   */
  projectId?: number;
  projectSlug: string;
  messages: ChatMessageResource[];
  session?: AssistantSessionResource;
  restarting?: boolean;
  onFocusStep: (stepId: string) => void;
  onRestartWarmSession: () => void;
  /**
   * Collapses the inspector pane to its `PaneRail` (or closes the narrow Sheet).
   */
  onClose?: () => void;
  closeLabel?: string;
  /**
   * Active `#Q`, `#F` or `#E` read view occupying the inspector pane (#Q5583).
   */
  reference?: InspectorReference;
  onBackReference?: () => void;
  onOpenReference?: (href: string) => boolean;
  /**
   * Operational `Job` session widgets ported from `ProjectJobAside`
   * (`AgentJobStepper`, `JobUsualBar`, `ProjectJobPullRequests`,
   * `ProjectJobLandingBatch`, #E236, #Q5600).
   */
  jobOperational?: ReactNode;
}

/**
 * Right inspector of Agents mode on the Folio workspace's panes (#Q5421,
 * #Q5579): opened by `PaneTabs` (Touched, Workspace, Session) with a collapse
 * button in the trailing slot, and titled `InspectorSection`s with plain 30 px
 * rows on the page background (no bordered cards, no muted micro-labels).
 */
const READ_FILES_INITIAL_CAP = 8;

const AssistantHarnessInspector = (props: AssistantHarnessInspectorProps) => {
  const [tab, setTab] = useState<InspectorTab>("touched");
  const alepha = useContext(AlephaContext);
  const currentProject = alepha
    ? alepha.store.get(currentProjectAtom)
    : undefined;
  const [expandedReadFilesFor, setExpandedReadFilesFor] = useState<
    string | null
  >(null);
  const readFilesScope =
    props.session?.hostJob?.id ?? props.messages[0]?.roomId ?? "__default__";
  const showAllReadFiles = expandedReadFilesFor === readFilesScope;

  const touched = useMemo(() => {
    const refs = new Set<string>();
    const attachments: Array<{ id: string; name: string; url: string }> = [];
    const seenAttachments = new Set<string>();

    for (const arg of props.session?.hostJob?.args ?? []) {
      const ref = arg.reference?.trim();
      if (!ref) continue;
      const typed = parseTypedReference(ref.startsWith("#") ? ref : `#${ref}`);
      if (typed) {
        refs.add(formatReference(typed.kind, typed.id));
      }
    }
    for (const msg of props.messages) {
      for (const ref of msg.references ?? []) {
        refs.add(ref.startsWith("#") ? ref : `#${ref}`);
      }
      for (const att of msg.attachments ?? []) {
        if (!seenAttachments.has(att.id)) {
          seenAttachments.add(att.id);
          attachments.push({ id: att.id, name: att.name, url: att.url });
        }
      }
    }
    const files = collectTouchedFiles(props.messages, props.session?.workspace);
    const editedFiles = files.filter((file) => file.kind === "edit");
    const readFiles = files.filter((file) => file.kind === "read");
    return {
      refs: [...refs],
      files,
      editedFiles,
      readFiles,
      attachments,
    };
  }, [props.messages, props.session?.hostJob?.args, props.session?.workspace]);

  const session = props.session;
  const hostJob = session?.hostJob;
  const isJobSession = session?.agent === "job" || Boolean(hostJob);
  const jobPullRequests = hostJob?.pullRequests ?? [];
  const jobDurationMs =
    hostJob?.startedAt && hostJob?.endedAt
      ? Math.max(0, Date.parse(hostJob.endedAt) - Date.parse(hostJob.startedAt))
      : undefined;
  const activeBusy =
    session?.activeStatus === "running" || session?.activeStatus === "paused";
  const restartDisabled = activeBusy || !session?.warm || props.restarting;
  const restartReason = activeBusy
    ? "Wait for the active turn or confirmation to finish before restarting."
    : !session?.warm
      ? "No warm session is running right now."
      : undefined;

  const contextPct =
    session?.contextTokens !== undefined &&
    session?.contextWindow !== undefined &&
    session.contextWindow > 0
      ? Math.min(
          100,
          Math.round((session.contextTokens / session.contextWindow) * 100),
        )
      : undefined;

  if (props.reference) {
    return (
      <div
        data-testid="assistant-harness-inspector"
        className="flex h-full min-h-0 flex-col text-[13px]"
      >
        <InspectorReferencePane
          reference={props.reference}
          onBack={props.onBackReference ?? (() => {})}
          onOpenReference={props.onOpenReference}
          onClose={props.onClose}
          closeLabel={props.closeLabel}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="assistant-harness-inspector"
      className="flex h-full min-h-0 flex-col text-[13px]"
    >
      <PaneTabs
        aria-label="Session inspector"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "touched", label: "Touched" },
          { id: "workspace", label: "Workspace" },
          { id: "session", label: "Session" },
        ]}
        trailing={
          props.onClose ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="minimal"
                    size="icon-sm"
                    aria-label={props.closeLabel ?? "Close session details"}
                    data-testid="assistant-inspector-collapse"
                    onClick={props.onClose}
                  />
                }
              >
                <PanelRightClose className="size-3.5" />
              </TooltipTrigger>
              <TooltipContent>
                {props.closeLabel ?? "Close session details"}
              </TooltipContent>
            </Tooltip>
          ) : undefined
        }
      />

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-3.5">
        {tab === "touched" && (
          <div
            data-testid="inspector-panel-touched"
            className="flex flex-col gap-3"
          >
            <InspectorSection title="Lore items">
              {touched.refs.length === 0 ? (
                <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
                  No Lore items referenced yet.
                </p>
              ) : (
                <div
                  data-testid="inspector-touched-refs"
                  className="py-1 text-[13px] leading-relaxed"
                >
                  {props.projectId ? (
                    <InlineTypedReferences
                      text={touched.refs.join(", ")}
                      projectId={props.projectId}
                      projectSlug={props.projectSlug}
                      onReferenceClick={props.onOpenReference}
                      linkTestId="inspector-touched-ref"
                    />
                  ) : (
                    touched.refs.map((ref, index) => {
                      const href = referenceHref(
                        props.projectSlug,
                        ref,
                        currentProject?.repositoryUrl,
                      );
                      const isExternal = href
                        ? /^https?:\/\//i.test(href)
                        : false;
                      return (
                        <Fragment key={ref}>
                          {index > 0 && ", "}
                          {href ? (
                            <a
                              href={href}
                              target={isExternal ? "_blank" : undefined}
                              rel={
                                isExternal ? "noopener noreferrer" : undefined
                              }
                              data-testid="inspector-touched-ref"
                              onClick={(event) => {
                                if (
                                  !isExternal &&
                                  props.onOpenReference &&
                                  isPlainLeftClick(event) &&
                                  props.onOpenReference(href)
                                ) {
                                  event.preventDefault();
                                }
                              }}
                              className={cn(
                                textLinkUnderlineClassName,
                                "text-link font-medium",
                              )}
                            >
                              {ref}
                            </a>
                          ) : (
                            <span className="font-medium">{ref}</span>
                          )}
                        </Fragment>
                      );
                    })
                  )}
                </div>
              )}
            </InspectorSection>

            {props.jobOperational}

            {!props.jobOperational && jobPullRequests.length > 0 && (
              <InspectorSection title="Pull requests" separator>
                <ul className="flex flex-col">
                  {jobPullRequests.map((pr) => (
                    <li key={pr.number}>
                      <a
                        href={pr.url}
                        target={
                          pr.url.startsWith("http") ? "_blank" : undefined
                        }
                        rel={
                          pr.url.startsWith("http") ? "noreferrer" : undefined
                        }
                        data-testid="inspector-touched-pr"
                        className="hover:bg-hover-weak -mx-1.5 flex min-h-[30px] items-center gap-2 rounded-md px-1.5 text-xs transition-colors"
                      >
                        <GitPullRequest
                          className="text-muted-foreground size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="shrink-0 font-mono">#{pr.number}</span>
                        <span className="min-w-0 flex-1 truncate">
                          {pr.title}
                        </span>
                        <Badge
                          variant="outline"
                          className="shrink-0 text-[10px]"
                        >
                          {pr.state}
                        </Badge>
                      </a>
                    </li>
                  ))}
                </ul>
              </InspectorSection>
            )}

            <InspectorSection title="Files" separator>
              {touched.files.length === 0 ? (
                <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
                  No files touched yet.
                </p>
              ) : (
                <div className="flex flex-col gap-1">
                  <ul className="flex flex-col">
                    {[
                      ...touched.editedFiles,
                      ...(showAllReadFiles
                        ? touched.readFiles
                        : touched.readFiles.slice(0, READ_FILES_INITIAL_CAP)),
                    ].map((file) => (
                      <li key={file.key}>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                data-testid="inspector-touched-file"
                                data-kind={file.kind}
                                data-path={file.path}
                                disabled={!file.stepId}
                                onClick={() =>
                                  file.stepId && props.onFocusStep(file.stepId)
                                }
                                className="hover:bg-hover-weak -mx-1.5 flex min-h-[30px] w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 py-1 text-start transition-colors disabled:cursor-default disabled:opacity-70"
                              />
                            }
                          >
                            {file.kind === "edit" ? (
                              <Pencil
                                className="text-primary size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            ) : (
                              <FileText
                                className="text-muted-foreground size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            <span className="flex min-w-0 flex-1 flex-col leading-tight">
                              <span
                                data-testid="inspector-touched-file-basename"
                                className="truncate font-mono text-xs font-medium"
                              >
                                {file.basename}
                              </span>
                              {file.dir && (
                                <span
                                  data-testid="inspector-touched-file-dir"
                                  className="text-muted-foreground truncate font-mono text-[11px]"
                                >
                                  {file.dir}
                                </span>
                              )}
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="left">
                            <span className="font-mono text-xs">
                              {file.path}
                            </span>
                          </TooltipContent>
                        </Tooltip>
                      </li>
                    ))}
                  </ul>
                  {touched.readFiles.length > READ_FILES_INITIAL_CAP && (
                    <button
                      type="button"
                      data-testid="inspector-touched-files-toggle"
                      onClick={() =>
                        setExpandedReadFilesFor(
                          showAllReadFiles ? null : readFilesScope,
                        )
                      }
                      className="text-muted-foreground hover:text-foreground self-start py-0.5 text-xs transition-colors"
                    >
                      {showAllReadFiles
                        ? "Show fewer"
                        : `Show ${touched.readFiles.length - READ_FILES_INITIAL_CAP} more`}
                    </button>
                  )}
                </div>
              )}
            </InspectorSection>
          </div>
        )}

        {tab === "workspace" && (
          <div
            data-testid="inspector-panel-workspace"
            className="flex flex-col gap-3"
          >
            <InspectorSection title="Workspace">
              <dl className="flex flex-col">
                <div className="flex min-h-[30px] items-center justify-between gap-2">
                  <dt className="text-muted-foreground">Workspace</dt>
                  <dd
                    data-testid="inspector-workspace-name"
                    className="truncate font-mono text-xs"
                  >
                    {session?.workspace ?? "Not started yet"}
                  </dd>
                </div>
                <div className="flex min-h-[30px] items-center justify-between gap-2">
                  <dt className="text-muted-foreground">Source</dt>
                  <dd
                    data-testid="inspector-workspace-source"
                    className="inline-flex items-center gap-1.5 font-mono text-xs"
                  >
                    <FolderGit2 className="size-3.5" aria-hidden="true" />
                    {session?.source === "write"
                      ? "worktree (write)"
                      : session?.source === "read"
                        ? "./src (read)"
                        : session?.sourceOverride === "none" &&
                            session.defaultSource === "read"
                          ? "none (narrowed)"
                          : "none"}
                  </dd>
                </div>
                {(hostJob?.branch ?? session?.ref) && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Branch</dt>
                    <dd
                      data-testid="inspector-workspace-ref"
                      className="truncate font-mono text-xs"
                    >
                      {hostJob?.branch ?? session?.ref}
                    </dd>
                  </div>
                )}
                {session?.commit && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Commit</dt>
                    <dd
                      data-testid="inspector-workspace-commit"
                      title={session.commit}
                      className="font-mono text-xs"
                    >
                      {session.commit.slice(0, 7)}
                    </dd>
                  </div>
                )}
              </dl>
            </InspectorSection>

            <InspectorSection title="Conversation files" separator>
              {touched.attachments.length === 0 ? (
                <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
                  No files sent yet.
                </p>
              ) : (
                <ul className="flex flex-col">
                  {touched.attachments.map((file) => (
                    <li key={file.id}>
                      <a
                        href={file.url}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:bg-hover-weak -mx-1.5 flex min-h-[30px] items-center gap-2 rounded-md px-1.5 text-[13px] transition-colors"
                      >
                        <Paperclip
                          className="text-muted-foreground size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {file.name}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </InspectorSection>
          </div>
        )}

        {tab === "session" && (
          <div
            data-testid="inspector-panel-session"
            className="flex flex-col gap-3"
          >
            <InspectorSection title="Session">
              <dl className="flex flex-col">
                {hostJob?.prompt && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Prompt</dt>
                    <dd
                      data-testid="inspector-session-prompt"
                      className="truncate font-mono text-xs"
                    >
                      {hostJob.prompt}
                    </dd>
                  </div>
                )}
                {hostJob && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Status</dt>
                    <dd
                      data-testid="inspector-session-job-status"
                      className="inline-flex items-center gap-1.5 text-xs"
                    >
                      <Badge variant="outline" className="text-[11px]">
                        {hostJob.status}
                      </Badge>
                      {jobDurationMs !== undefined && (
                        <span className="text-muted-foreground font-mono">
                          {formatTurnDuration(jobDurationMs)}
                        </span>
                      )}
                    </dd>
                  </div>
                )}
                {session?.machineSlug && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Machine</dt>
                    <dd
                      data-testid="inspector-session-machine"
                      className="font-mono text-xs"
                    >
                      {session.machineSlug}
                    </dd>
                  </div>
                )}
                {session?.runner && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Runner</dt>
                    <dd
                      data-testid="inspector-session-runner"
                      className="font-mono text-xs"
                    >
                      {session.runner}
                    </dd>
                  </div>
                )}
                {session?.runner && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Account</dt>
                    <dd
                      data-testid="inspector-session-account"
                      className="truncate text-xs"
                    >
                      {session.accountName ?? "signed in on the host"}
                    </dd>
                  </div>
                )}
                {session && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Model</dt>
                    <dd
                      data-testid="inspector-session-model"
                      className="truncate font-mono text-xs"
                    >
                      {session.model}
                      {session.modelOverride ? " (override)" : ""}
                    </dd>
                  </div>
                )}
                {!isJobSession && session && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">State</dt>
                    <dd
                      data-testid="inspector-session-warm"
                      className="inline-flex items-center gap-1.5 text-xs"
                    >
                      <span
                        className={cn(
                          "inline-block size-2 rounded-full",
                          session.warm
                            ? "bg-success-text"
                            : "bg-muted-foreground/40",
                        )}
                      />
                      {session.warm ? "Warm" : "Cold"}
                    </dd>
                  </div>
                )}
                {(hostJob?.turns ?? session?.turns) !== undefined && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Turns</dt>
                    <dd className="font-mono text-xs">
                      {hostJob?.turns ?? session?.turns}
                      {session?.lastTurnMs !== undefined
                        ? ` · last ${formatTurnDuration(session.lastTurnMs)}`
                        : ""}
                    </dd>
                  </div>
                )}
                {(hostJob?.inputTokens !== undefined ||
                  hostJob?.outputTokens !== undefined) && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Tokens</dt>
                    <dd
                      data-testid="inspector-session-tokens"
                      className="font-mono text-xs"
                    >
                      {(hostJob.inputTokens ?? 0).toLocaleString()} in ·{" "}
                      {(hostJob.outputTokens ?? 0).toLocaleString()} out
                    </dd>
                  </div>
                )}
                {hostJob?.costUsd !== undefined && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Cost</dt>
                    <dd
                      data-testid="inspector-session-cost"
                      className="font-mono text-xs"
                    >
                      ${hostJob.costUsd.toFixed(4)}
                    </dd>
                  </div>
                )}
              </dl>
            </InspectorSection>

            {session?.contextTokens !== undefined && (
              <InspectorSection title="Context" separator>
                <div
                  data-testid="inspector-session-context"
                  className="flex flex-col gap-1.5 py-1"
                >
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="text-muted-foreground">Tokens</span>
                    <span className="font-mono">
                      {session.contextWindow
                        ? `${session.contextTokens.toLocaleString()} / ${session.contextWindow.toLocaleString()}`
                        : `${session.contextTokens.toLocaleString()} tokens`}
                    </span>
                  </div>
                  {contextPct !== undefined && (
                    <div
                      data-testid="inspector-session-context-meter"
                      className="bg-muted h-1.5 w-full overflow-hidden rounded-full"
                    >
                      <div
                        className="bg-primary h-full rounded-full transition-all"
                        style={{ width: `${contextPct}%` }}
                      />
                    </div>
                  )}
                </div>
              </InspectorSection>
            )}

            {!isJobSession && (
              <div className="border-border mx-[19px] border-t pt-3">
                {restartReason ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span
                          className="block w-full"
                          data-testid="inspector-restart-warm-tooltip-trigger"
                        />
                      }
                    >
                      <Button
                        type="button"
                        size="sm"
                        variant="outlined"
                        disabled={restartDisabled}
                        data-testid="inspector-restart-warm"
                        onClick={props.onRestartWarmSession}
                        className="w-full gap-1.5"
                      >
                        <RefreshCw
                          className={cn(
                            "size-3.5",
                            props.restarting && "animate-spin",
                          )}
                          aria-hidden="true"
                        />
                        <span>Restart warm session</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{restartReason}</TooltipContent>
                  </Tooltip>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outlined"
                    disabled={restartDisabled}
                    data-testid="inspector-restart-warm"
                    onClick={props.onRestartWarmSession}
                    className="w-full gap-1.5"
                  >
                    <RefreshCw
                      className={cn(
                        "size-3.5",
                        props.restarting && "animate-spin",
                      )}
                      aria-hidden="true"
                    />
                    <span>Restart warm session</span>
                  </Button>
                )}
                {restartReason && (
                  <p className="text-muted-foreground mt-1.5 text-xs">
                    {restartReason}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default AssistantHarnessInspector;

type InspectorTab = "touched" | "workspace" | "session";

const referenceHref = (
  projectSlug: string,
  ref: string,
  repositoryUrl?: string | null,
): string | undefined => {
  const typed = parseTypedReference(ref.startsWith("#") ? ref : `#${ref}`);
  if (!typed) return undefined;
  if (typed.kind === "quest") return `/${projectSlug}/quests/${typed.id}`;
  if (typed.kind === "folio") return `/${projectSlug}/folios/${typed.id}`;
  if (typed.kind === "epic") return `/${projectSlug}/epics/${typed.id}`;
  if (typed.kind === "feedback") return `/${projectSlug}/feedback/${typed.id}`;
  if (typed.kind === "pull_request") {
    const links = repositoryLinks(repositoryUrl);
    if (links && links.forge !== "lore") {
      return links.pullRequest(typed.id);
    }
    return `/${projectSlug}/code/pulls/${typed.id}`;
  }
  return undefined;
};

const formatTurnDuration = (ms: number): string => {
  if (ms < 1000) return `${ms}ms`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
};
