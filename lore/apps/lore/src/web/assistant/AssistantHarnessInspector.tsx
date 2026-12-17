import { Button, cn } from "@alepha/ui";
import type {
  AssistantSessionResource,
  ChatMessageResource,
} from "@lore/chat/schemas";
import {
  ExternalLink,
  FileText,
  FolderGit2,
  Hash,
  Paperclip,
  Pencil,
  RefreshCw,
} from "lucide-react";
import { useMemo, useState } from "react";

export interface AssistantHarnessInspectorProps {
  projectSlug: string;
  messages: ChatMessageResource[];
  session?: AssistantSessionResource;
  restarting?: boolean;
  onFocusStep: (stepId: string) => void;
  onRestartWarmSession: () => void;
}

/**
 * Collapsible right inspector of the expanded Lore Bot Harness (#Q5421):
 * - **Touched**: Lore references (`#Q`, `#F`, `#E`, `#P`) and read/edit files
 *   derived client-side from loaded messages; clicking a file focuses and
 *   scrolls to its trace step via `#Q5419`.
 * - **Workspace**: `chat-<sessionId>`, effective `./src` mode, `ref`/`commit`,
 *   and files attached in the conversation.
 * - **Session**: machine, runner, account (`"signed in on the host"` for
 *   host-login runners), model, warm dot, context meter (hidden when no
 *   `contextWindow`), turns/last duration, `machine:read`-gated Host Job link,
 *   and `Restart warm session`.
 */
const AssistantHarnessInspector = (props: AssistantHarnessInspectorProps) => {
  const [tab, setTab] = useState<InspectorTab>("touched");

  const touched = useMemo(() => {
    const refs = new Set<string>();
    const files: Array<{
      key: string;
      stepId?: string;
      target: string;
      kind: "read" | "edit";
    }> = [];
    const seenFiles = new Set<string>();
    const attachments: Array<{ id: string; name: string; url: string }> = [];
    const seenAttachments = new Set<string>();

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
      for (const step of msg.agentRun?.tools ?? []) {
        if ((step.kind === "read" || step.kind === "edit") && step.target) {
          const dedupeKey = `${step.kind}:${step.target}`;
          if (!seenFiles.has(dedupeKey)) {
            seenFiles.add(dedupeKey);
            files.push({
              key: step.id ?? dedupeKey,
              stepId: step.id,
              target: step.target,
              kind: step.kind,
            });
          }
        }
      }
    }
    return {
      refs: [...refs],
      files,
      attachments,
    };
  }, [props.messages]);

  const session = props.session;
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

  return (
    <div
      data-testid="assistant-harness-inspector"
      className="flex h-full min-h-0 flex-col text-xs"
    >
      <div
        role="tablist"
        aria-label="Session inspector"
        className="border-border flex shrink-0 border-b px-2 pt-2"
      >
        {(
          [
            { id: "touched", label: "Touched" },
            { id: "workspace", label: "Workspace" },
            { id: "session", label: "Session" },
          ] as const
        ).map((item) => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`inspector-tab-${item.id}`}
              onClick={() => setTab(item.id)}
              className={cn(
                "hover:bg-hover-weak rounded-t-md px-2.5 py-1.5 text-xs transition-colors",
                selected
                  ? "bg-hover text-foreground font-medium"
                  : "text-muted-foreground",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "touched" && (
          <div
            data-testid="inspector-panel-touched"
            className="flex flex-col gap-4"
          >
            <div>
              <h3 className="text-muted-foreground mb-1.5 text-[11px] font-medium tracking-wide uppercase">
                Lore items
              </h3>
              {touched.refs.length === 0 ? (
                <p className="text-muted-foreground">
                  No Lore items referenced yet.
                </p>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {touched.refs.map((ref) => {
                    const href = referenceHref(props.projectSlug, ref);
                    return (
                      <li key={ref}>
                        {href ? (
                          <a
                            href={href}
                            data-testid="inspector-touched-ref"
                            className="bg-card hover:bg-hover-weak border-border inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px]"
                          >
                            <Hash className="size-3" aria-hidden="true" />
                            {ref.replace(/^#/, "")}
                          </a>
                        ) : (
                          <span className="bg-card border-border inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px]">
                            {ref}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div>
              <h3 className="text-muted-foreground mb-1.5 text-[11px] font-medium tracking-wide uppercase">
                Files
              </h3>
              {touched.files.length === 0 ? (
                <p className="text-muted-foreground">No files touched yet.</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {touched.files.map((file) => (
                    <li key={file.key}>
                      <button
                        type="button"
                        data-testid="inspector-touched-file"
                        disabled={!file.stepId}
                        onClick={() =>
                          file.stepId && props.onFocusStep(file.stepId)
                        }
                        className="hover:bg-hover-weak flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-start font-mono text-[11px] disabled:cursor-default disabled:opacity-70"
                      >
                        {file.kind === "edit" ? (
                          <Pencil
                            className="text-muted-foreground size-3 shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileText
                            className="text-muted-foreground size-3 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">
                          {file.target}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {tab === "workspace" && (
          <div
            data-testid="inspector-panel-workspace"
            className="flex flex-col gap-3"
          >
            <dl className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted-foreground">Workspace</dt>
                <dd
                  data-testid="inspector-workspace-name"
                  className="truncate font-mono text-[11px]"
                >
                  {session?.workspace ?? "Not started yet"}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-muted-foreground">Source</dt>
                <dd
                  data-testid="inspector-workspace-source"
                  className="inline-flex items-center gap-1 font-mono text-[11px]"
                >
                  <FolderGit2 className="size-3" aria-hidden="true" />
                  {session?.source === "read"
                    ? "./src (read)"
                    : session?.sourceOverride === "none" &&
                        session.defaultSource === "read"
                      ? "none (narrowed)"
                      : "none"}
                </dd>
              </div>
              {session?.ref && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-foreground">Branch</dt>
                  <dd
                    data-testid="inspector-workspace-ref"
                    className="truncate font-mono text-[11px]"
                  >
                    {session.ref}
                  </dd>
                </div>
              )}
              {session?.commit && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-foreground">Commit</dt>
                  <dd
                    data-testid="inspector-workspace-commit"
                    title={session.commit}
                    className="font-mono text-[11px]"
                  >
                    {session.commit.slice(0, 7)}
                  </dd>
                </div>
              )}
            </dl>

            <div className="border-border border-t pt-3">
              <h3 className="text-muted-foreground mb-1.5 text-[11px] font-medium tracking-wide uppercase">
                Conversation files
              </h3>
              {touched.attachments.length === 0 ? (
                <p className="text-muted-foreground">No files sent yet.</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {touched.attachments.map((file) => (
                    <li key={file.id}>
                      <a
                        href={file.url}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:bg-hover-weak flex items-center gap-1.5 rounded px-1.5 py-1 text-xs"
                      >
                        <Paperclip
                          className="text-muted-foreground size-3 shrink-0"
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
            </div>
          </div>
        )}

        {tab === "session" && (
          <div
            data-testid="inspector-panel-session"
            className="flex flex-col gap-3"
          >
            <dl className="flex flex-col gap-2">
              {session?.machineSlug && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-foreground">Machine</dt>
                  <dd
                    data-testid="inspector-session-machine"
                    className="font-mono text-[11px]"
                  >
                    {session.machineSlug}
                  </dd>
                </div>
              )}
              {session?.runner && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-foreground">Runner</dt>
                  <dd
                    data-testid="inspector-session-runner"
                    className="font-mono text-[11px]"
                  >
                    {session.runner}
                  </dd>
                </div>
              )}
              {session?.runner && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-foreground">Account</dt>
                  <dd
                    data-testid="inspector-session-account"
                    className="truncate text-[11px]"
                  >
                    {session.accountName ?? "signed in on the host"}
                  </dd>
                </div>
              )}
              {session && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-foreground">Model</dt>
                  <dd
                    data-testid="inspector-session-model"
                    className="truncate font-mono text-[11px]"
                  >
                    {session.model}
                    {session.modelOverride ? " (override)" : ""}
                  </dd>
                </div>
              )}
              {session && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">State</dt>
                  <dd
                    data-testid="inspector-session-warm"
                    className="inline-flex items-center gap-1.5 text-[11px]"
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
              {session?.turns !== undefined && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-foreground">Turns</dt>
                  <dd className="font-mono text-[11px]">
                    {session.turns}
                    {session.lastTurnMs !== undefined
                      ? ` · last ${formatTurnDuration(session.lastTurnMs)}`
                      : ""}
                  </dd>
                </div>
              )}
            </dl>

            {session?.contextTokens !== undefined && (
              <div
                data-testid="inspector-session-context"
                className="border-border flex flex-col gap-1.5 border-t pt-3"
              >
                <div className="flex items-baseline justify-between text-[11px]">
                  <span className="text-muted-foreground">Context</span>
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
            )}

            {session?.jobId && (
              <div className="border-border border-t pt-3">
                <a
                  href={`/${props.projectSlug}/jobs/${session.jobId}`}
                  data-testid="inspector-session-job-link"
                  className="text-primary inline-flex items-center gap-1 text-xs underline-offset-2 hover:underline"
                >
                  <ExternalLink className="size-3" aria-hidden="true" />
                  <span>View Host Job</span>
                </a>
              </div>
            )}

            <div className="border-border border-t pt-3">
              <Button
                type="button"
                size="sm"
                variant="outlined"
                disabled={restartDisabled}
                title={restartReason}
                data-testid="inspector-restart-warm"
                onClick={props.onRestartWarmSession}
                className="w-full gap-1.5"
              >
                <RefreshCw
                  className={cn("size-3.5", props.restarting && "animate-spin")}
                  aria-hidden="true"
                />
                <span>Restart warm session</span>
              </Button>
              {restartReason && (
                <p className="text-muted-foreground mt-1.5 text-[11px]">
                  {restartReason}
                </p>
              )}
            </div>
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
): string | undefined => {
  const clean = ref.replace(/^#/, "");
  const prefix = clean[0]?.toUpperCase();
  const num = clean.slice(1);
  if (!/^\d+$/.test(num)) return undefined;
  if (prefix === "Q") return `/${projectSlug}/quests/${num}`;
  if (prefix === "F") return `/${projectSlug}/folios/${num}`;
  if (prefix === "E") return `/${projectSlug}/epics/${num}`;
  if (prefix === "P") return `/${projectSlug}/feedback/${num}`;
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
