import { ChatFeedHub } from "@lore/chat/web";
import type { JobCiRunController } from "@lore/core/api";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  jobCiRunsAtom,
} from "@lore/core/web";
import {
  useAction,
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useEffect, useRef, useState } from "react";

import { SessionLive } from "./SessionLive.ts";

/**
 * Keeps `jobCiRunsAtom` (#Q6574), mounted once at the layout's root. The
 * project's moving runs are read once, again when a job's answer starts one,
 * and every five seconds only while one moves.
 */
const JobCiFeed = () => {
  const alepha = useAlepha();
  const hub = useInject(ChatFeedHub);
  const api = useClient<JobCiRunController>();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const enabled =
    Boolean(project) &&
    hasCapability(project!, "prompts") &&
    canInProject(project!, "machine:read");
  // What the answers seen so far started, by message.
  const seen = useRef(new Map<string, string>());
  const [started, setStarted] = useState(0);

  useEffect(() => {
    seen.current.clear();
    if (!enabled) return;
    return hub.onFrame((frame) => {
      if (
        frame.projectId !== projectId ||
        (frame.type !== "message.created" && frame.type !== "message.updated")
      ) {
        return;
      }
      const starters = SessionLive.ciStarters(frame.message);
      if (!starters || seen.current.get(frame.message.id) === starters) return;
      seen.current.set(frame.message.id, starters);
      setStarted((count) => count + 1);
    });
  }, [hub, projectId, enabled]);

  const query = useQuery(
    {
      key: ["job-ci-runs", projectId, "moving"],
      enabled,
      handler: () => api.listJobCiRuns({ params: { projectId }, query: {} }),
    },
    [projectId, enabled, started],
  );
  const runs = enabled ? query.data?.runs : undefined;
  const moves = Boolean(runs?.length);
  useAction(
    {
      runEvery: moves ? [5, "seconds"] : undefined,
      handler: async () => {
        await query.refetch();
      },
    },
    [moves, query.refetch],
  );

  useEffect(() => {
    alepha.store.set(jobCiRunsAtom, runs ?? []);
  }, [alepha, runs]);

  return null;
};

export default JobCiFeed;
