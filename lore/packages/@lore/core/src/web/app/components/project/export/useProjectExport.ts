import { AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useAlepha,
  useClient,
  useInject,
  useStore,
} from "alepha/react";
import { useState } from "react";

import type { ProjectExportController } from "../../../../../api/controllers/ProjectExportController.ts";
import type { ProjectExportResource } from "../../../../../api/schemas/projectExportSchema.ts";
import type { ProjectExportStart } from "../../../../../api/schemas/projectExportStartSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { BrowserDownload } from "../../../services/BrowserDownload.ts";

/**
 * How often the export's status is read while its job runs.
 */
const POLL_MILLIS = 1_000;

/**
 * How long the page waits for a build, as the CLI does: past it the button
 * stops and says so. The server fails an export left pending past half an
 * hour, so the next start is not refused.
 */
const WAIT_MILLIS = 10 * 60_000;

/**
 * A project export from the browser (#E198): start it, wait for the job,
 * and hand the file to the browser as a download. The Settings Data card,
 * an epic's Export and the quest list's selection are this with different
 * kinds and filters.
 *
 * A refused start or a failed build throws, so the root
 * `ActionErrorToaster` says why; `last` is the latest export done, for a
 * second download while it lasts.
 */
export const useProjectExport = () => {
  const api = useClient<ProjectExportController>();
  const dateTime = useInject(DateTimeProvider);
  // Resolved when a file is saved, not at render: a page rendering this
  // hook in a spec's container never registers it after the lock.
  const alepha = useAlepha();
  const [project] = useStore(currentProjectAtom);
  const [last, setLast] = useState<ProjectExportResource>();

  const save = async (ready: ProjectExportResource) => {
    if (!project) return;
    const file = (await api.downloadProjectExport({
      params: { id: project.id, exportId: ready.id },
    })) as unknown as Blob;
    alepha.inject(BrowserDownload).save(
      new Blob([await file.arrayBuffer()], {
        type: file.type || "application/octet-stream",
      }),
      ready.filename ?? `export-${ready.id}`,
    );
  };

  const run = useAction<
    [ProjectExportStart],
    ProjectExportResource | undefined
  >(
    {
      handler: async (_ctx, body) => {
        if (!project) return undefined;
        const started = await api.startProjectExport({
          params: { id: project.id },
          body,
        });
        let status = started;
        const deadline = dateTime.nowMillis() + WAIT_MILLIS;
        while (status.status === "pending") {
          if (dateTime.nowMillis() > deadline) {
            throw new AlephaError(
              "The export is taking too long. Try again later.",
            );
          }
          await dateTime.wait(POLL_MILLIS);
          status = await api.getProjectExport({
            params: { id: project.id, exportId: started.id },
          });
        }
        if (status.status === "failed") {
          throw new AlephaError(status.error ?? "The export failed");
        }
        setLast(status);
        await save(status);
        return status;
      },
    },
    [alepha, api, dateTime, project],
  );

  const again = useAction<[ProjectExportResource], void>(
    { handler: async (_ctx, ready) => save(ready) },
    [alepha, api, project],
  );

  return { run, again, last, can: api.startProjectExport.can() };
};
