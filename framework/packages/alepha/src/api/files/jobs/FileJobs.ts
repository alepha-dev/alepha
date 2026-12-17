import { $inject, AlephaError } from "alepha";
import { $job } from "alepha/api/jobs";

import { FileService } from "../services/FileService.ts";

export class FileJobs {
  protected readonly fileService = $inject(FileService);

  public readonly purgeFiles = $job({
    name: "system.files.purge-deleted",
    description: "Deletes stored files past their expiration date in batches.",
    cron: "0 * * * *", // Hourly at minute 0
    timeout: [30, "seconds"],
    handler: async () => {
      const files = await this.fileService.findExpiredFiles();
      if (files.length === 0) {
        return;
      }

      // Batched per bucket (#Q5399) to avoid per-file SELECT/DELETE queries
      // while keeping fault isolation when a `$storage` is missing or a
      // storage delete fails.
      const { failed } = await this.fileService.purgeFiles(files);

      // Every bucket/chunk was tried; the run still ends in error, so an
      // outage of the storage or the database is not a green run.
      if (failed > 0) {
        throw new AlephaError(
          `Failed to purge ${failed} of ${files.length} expired files`,
        );
      }
    },
  });
}
