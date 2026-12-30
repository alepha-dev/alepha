import { ChatFeedHub } from "@lore/chat/web";
import { currentProjectAtom, jobLiveAtom } from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useAlepha, useInject, useStore } from "alepha/react";
import { useEffect } from "react";

import { JobLiveEntry } from "./JobLiveEntry.ts";

/**
 * Keeps `jobLiveAtom` from the member's live feed (#Q6544), mounted once at
 * the layout's root: a job's session need not be open for its step to show
 * in a list.
 */
const JobLiveFeed = () => {
  const alepha = useAlepha();
  const hub = useInject(ChatFeedHub);
  const dateTime = useInject(DateTimeProvider);
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id;

  useEffect(() => {
    alepha.store.set(jobLiveAtom, {});
    if (!projectId) return;
    return hub.onFrame((frame) => {
      if (
        frame.projectId !== projectId ||
        (frame.type !== "message.created" && frame.type !== "message.updated")
      ) {
        return;
      }
      const entries = alepha.store.get(jobLiveAtom);
      const next = JobLiveEntry.merge(
        entries,
        frame.message,
        dateTime.nowMillis(),
      );
      if (next !== entries) alepha.store.set(jobLiveAtom, next);
    });
  }, [alepha, hub, dateTime, projectId]);

  return null;
};

export default JobLiveFeed;
