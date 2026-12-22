import type { CodeBrowserController } from "@lore/build/api";
import type { CodePatchFile } from "@lore/build/web";
import type { HostJobController } from "@lore/core/api";
import { canInProject, currentProjectAtom } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { isHttpError } from "alepha/server";
import { useMemo } from "react";

import type { SessionFileStep } from "./sessionFiles.ts";
import {
  applyEdits,
  editHunks,
  revertEdits,
  type SessionFileEdit,
  textHunks,
} from "./sessionFileText.ts";
import type { SessionCode } from "./useSessionCode.ts";

export interface SessionFile {
  loading: boolean;
  failed: boolean;
  retry: () => void;
  /**
   * The file as the bot left it. Absent for a file that is nowhere to read,
   * and for one that is not text (`status`).
   */
  text?: string;
  status?: "binary" | "too_large";
  /**
   * Where it was read: the revision to link, and the commit whose lines
   * these are, absent once the text is not that commit's any more.
   */
  ref?: string;
  sha?: string;
  /**
   * What the session changed in it.
   */
  patch?: CodePatchFile;
}

/**
 * One file of a session (#Q6154), with its edits applied: a bot at work has
 * pushed nothing yet, so its edits are made again over what the repository
 * has. The edits come from the session itself; one whose text was cut for
 * the thread is read whole from its job's log.
 */
export const useSessionFile = (
  code: SessionCode,
  path: string,
  steps: ReadonlyArray<SessionFileStep>,
): SessionFile => {
  const api = useClient<CodeBrowserController>();
  const jobs = useClient<HostJobController>();
  const [project] = useStore(currentProjectAtom);
  const { projectId, refs } = code;

  const stored = useQuery(
    {
      key: ["session-file", projectId, path, ...refs],
      staleTime: [30, "seconds"],
      handler: async () => {
        for (const ref of refs) {
          try {
            const file = await api.getCodeFile({
              params: { projectId },
              query: { ref, path },
            });
            return { file, ref };
          } catch (error) {
            if (!isHttpError(error, 404)) throw error;
          }
        }
        // New: the bot has not pushed it.
        return {};
      },
      onError: () => {},
    },
    [projectId, path, refs.join(" ")],
  );

  const edited = useMemo(
    () => steps.filter((it) => it.kind === "edit" && it.path === path),
    [steps, path],
  );
  const cut = edited.filter((it) => !it.card || it.card.truncated);
  const cutIds = cut.map((it) => it.id).join(",");
  const whole = useQuery(
    {
      enabled:
        cut.length > 0 &&
        cut.every((it) => it.id && it.jobId) &&
        project !== undefined &&
        canInProject(project, "machine:read"),
      key: ["session-file-steps", projectId, cutIds],
      // An ended step never changes.
      staleTime: [1, "hour"],
      handler: async () => {
        const read = await Promise.all(
          [...new Set(cut.map((it) => it.jobId!))].map(async (jobId) => {
            const ids = cut.filter((it) => it.jobId === jobId);
            const { steps: full } = await jobs.getJobSteps({
              params: { jobId },
              query: { ids: ids.map((it) => it.id).join(",") },
            });
            return full;
          }),
        );
        return read.flat();
      },
      onError: () => {},
    },
    [projectId, cutIds, project?.id],
  );

  const file = stored.data?.file;
  const text = file?.path === path ? file.text : undefined;
  // The answer of the file shown before, held while this one loads.
  const other = file !== undefined && file.path !== path;
  const loading = !stored.error && (stored.data === undefined || other);

  const made = useMemo(() => {
    if (!edited.length || loading) return undefined;
    const edits: SessionFileEdit[] = [];
    let complete = true;
    for (const step of edited) {
      const full = whole.data?.find((it) => it.id === step.id);
      const change = full?.hunks ? full : step.card;
      if (!change?.hunks) {
        complete = false;
        continue;
      }
      if (change.truncated) complete = false;
      for (const hunk of change.hunks) {
        edits.push({
          ...hunk,
          ...(change.created
            ? { write: "created" }
            : change.rewritten
              ? { write: "rewritten" }
              : {}),
        });
      }
    }
    const after = complete ? applyEdits(text, edits) : undefined;
    const before =
      after === undefined
        ? undefined
        : after.made === edits.length
          ? (text ?? "")
          : revertEdits(after.text, edits);
    const hunks =
      after === undefined || before === undefined
        ? editHunks(path, edits)
        : textHunks(path, before, after.text);
    const count = (kind: "add" | "del") =>
      hunks.reduce(
        (sum, hunk) => sum + hunk.lines.filter((it) => it.kind === kind).length,
        0,
      );
    const patch: CodePatchFile = {
      path,
      kind: edits.some((it) => it.write === "created") ? "added" : "modified",
      generated: false,
      submodule: false,
      status: "loaded",
      hunks,
      additions: count("add"),
      deletions: count("del"),
    };
    return { text: after?.text, patch };
  }, [edited, loading, text, whole.data, path]);

  const shown = made?.text ?? text;
  return {
    loading,
    failed: Boolean(stored.error) && !stored.data,
    retry: () => void stored.refetch(),
    ...(shown !== undefined ? { text: shown } : {}),
    ...(file && !other && file.status !== "ok" ? { status: file.status } : {}),
    ...(file && !other ? { ref: stored.data?.ref } : {}),
    ...(file && !other && shown === text ? { sha: file.revision.sha } : {}),
    ...(made ? { patch: made.patch } : {}),
  };
};
