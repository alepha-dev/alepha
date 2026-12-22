import {
  Badge,
  Button,
  cn,
  PaneTabs,
  PaneTabsPanel,
  textLinkUnderlineClassName,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import {
  AttachmentLightbox,
  attachmentPreview,
  type PreviewableAttachment,
} from "@alepha/ui/lightbox";
import type {
  AssistantSessionResource,
  ChatMessageResource,
} from "@lore/chat/schemas";
import type { HostJobResource } from "@lore/core/schemas";
import {
  formatReference,
  InlineTypedReferences,
  type InspectorReference,
  InspectorReferencePane,
  InspectorSection,
  isPlainLeftClick,
  parseTypedReference,
} from "@lore/core/web";
import {
  FileText,
  FolderGit2,
  PanelRightClose,
  Paperclip,
  Pencil,
  RefreshCw,
} from "lucide-react";
import { Fragment, type ReactNode, useMemo, useState } from "react";

import { collectTouchedFiles } from "./assistantTouchedFiles.ts";
import InspectorCredentialRow from "./InspectorCredentialRow.tsx";
import { RUNNER_AGENT_ID } from "./useAssistantAgents.ts";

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
   * (`AgentJobStepper`, `JobUsualBar`, #E236, #Q5600).
   */
  jobOperational?: ReactNode;
  /**
   * The GitHub credential the session's job ran with (#Q6032), absent when
   * its project's repository is not on GitHub.
   */
  githubCredential?: HostJobResource["input"]["credential"];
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
  const [expandedReadFilesFor, setExpandedReadFilesFor] = useState<
    string | null
  >(null);
  const readFilesScope =
    props.session?.hostJob?.id ?? props.messages[0]?.roomId ?? "__default__";
  const showAllReadFiles = expandedReadFilesFor === readFilesScope;
  const [openFileId, setOpenFileId] = useState<string | null>(null);

  const touched = useMemo(() => {
    const refs = new Set<string>();
    const attachments: Array<{
      id: string;
      name: string;
      url: string;
      mimeType: string;
    }> = [];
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
          attachments.push({
            id: att.id,
            name: att.name,
            url: att.url,
            mimeType: att.mimeType,
          });
        }
      }
    }
    // What `AttachmentLightbox` can show, in list order, so its carousel
    // steps through the conversation's previewable files (#Q5758). A file
    // it cannot preview stays a plain link.
    const previewable: PreviewableAttachment[] = attachments
      .filter(
        (att) => attachmentPreview(att.name, att.mimeType).kind !== "none",
      )
      .map((att) => ({
        fileId: att.id,
        name: att.name,
        mimeType: att.mimeType,
        src: att.url,
      }));
    const files = collectTouchedFiles(props.messages, props.session?.workspace);
    const editedFiles = files.filter((file) => file.kind === "edit");
    const readFiles = files.filter((file) => file.kind === "read");
    return {
      refs: [...refs],
      files,
      editedFiles,
      readFiles,
      attachments,
      previewable,
    };
  }, [props.messages, props.session?.hostJob?.args, props.session?.workspace]);

  const session = props.session;
  const hostJob = session?.hostJob;
  const isJobSession = session?.agent === RUNNER_AGENT_ID || Boolean(hostJob);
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
      // Clips the panes' horizontal slide; the pane body scrolls itself.
      className="flex h-full min-h-0 flex-col overflow-hidden text-[13px]"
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

      <PaneTabsPanel
        tabs={INSPECTOR_PANES}
        value={tab}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-3.5"
      >
        {tab === "touched" && (
          <div
            data-testid="inspector-panel-touched"
            className="flex flex-col gap-3"
          >
            <InspectorSection title="Items">
              {touched.refs.length === 0 ? (
                <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
                  No items referenced yet.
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
                      const href = referenceHref(props.projectSlug, ref);
                      return (
                        <Fragment key={ref}>
                          {index > 0 && ", "}
                          {href ? (
                            <a
                              href={href}
                              data-testid="inspector-touched-ref"
                              onClick={(event) => {
                                if (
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
                {props.githubCredential && (
                  <InspectorCredentialRow credential={props.githubCredential} />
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
                        onClick={(event) => {
                          // A plain click on a file the lightbox can show
                          // opens it there; a modified or middle click, or a
                          // file it cannot show, stays the link (#Q5758).
                          if (
                            !isPlainLeftClick(event) ||
                            !touched.previewable.some(
                              (it) => it.fileId === file.id,
                            )
                          ) {
                            return;
                          }
                          event.preventDefault();
                          setOpenFileId(file.id);
                        }}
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
              {touched.previewable.length > 0 && (
                <AttachmentLightbox
                  items={touched.previewable}
                  openId={openFileId}
                  onOpenChange={(open) => !open && setOpenFileId(null)}
                />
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
      </PaneTabsPanel>
    </div>
  );
};

export default AssistantHarnessInspector;

type InspectorTab = "touched" | "workspace" | "session";

/** The panes in the order their segments are drawn: the slide's direction. */
const INSPECTOR_PANES: readonly InspectorTab[] = [
  "touched",
  "workspace",
  "session",
];

const referenceHref = (
  projectSlug: string,
  ref: string,
): string | undefined => {
  const typed = parseTypedReference(ref.startsWith("#") ? ref : `#${ref}`);
  if (!typed) return undefined;
  if (typed.kind === "quest") return `/${projectSlug}/quests/${typed.id}`;
  if (typed.kind === "folio") return `/${projectSlug}/folios/${typed.id}`;
  if (typed.kind === "epic") return `/${projectSlug}/epics/${typed.id}`;
  if (typed.kind === "feedback") return `/${projectSlug}/feedback/${typed.id}`;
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
