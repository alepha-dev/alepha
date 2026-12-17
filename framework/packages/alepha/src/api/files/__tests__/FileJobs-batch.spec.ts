import {
  Alepha,
  AlephaError,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { FileStorageProvider, MemoryFileStorageProvider } from "alepha/bucket";
import { DateTimeProvider } from "alepha/datetime";
import { FileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { $storage, AlephaApiFiles, FileJobs, FileService } from "../index.ts";

class MultiBucketStorages {
  avatars = $storage({ name: "avatars" });
  exports = $storage({ name: "exports" });
}

class FlakyStorageProvider extends MemoryFileStorageProvider {
  public failingBuckets = new Set<string>();

  override async deleteMany(
    bucketName: string,
    fileIds: string[],
  ): Promise<void> {
    if (this.failingBuckets.has(bucketName)) {
      throw new AlephaError(`Simulated storage outage on ${bucketName}`);
    }
    await super.deleteMany(bucketName, fileIds);
  }
}

describe("FileJobs batched purge (#Q5399)", () => {
  it("purges >10 expired files across multiple buckets in batches with zero runtime violations", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:", LOG_LEVEL: "error" },
    })
      .with({ provide: FileStorageProvider, use: MemoryFileStorageProvider })
      .with(AlephaApiFiles)
      .with(MultiBucketStorages);

    const violations = alepha.inject(RuntimeViolationRecorder);
    const rules = alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;

    const jobs = alepha.inject(FileJobs);
    const service = alepha.inject(FileService);
    const dtp = alepha.inject(DateTimeProvider);
    const fs = alepha.inject(FileSystemProvider);
    const storage = alepha.inject(MemoryFileStorageProvider);

    await alepha.start();

    const expired = dtp.now().subtract(1, "hour").toISOString();
    const future = dtp.now().add(2, "hours").toISOString();

    const buckets = ["default", "avatars", "exports"] as const;
    for (let i = 0; i < 25; i++) {
      await service.uploadFile(fs.createFile({ text: `expired-${i}` }), {
        bucket: buckets[i % buckets.length],
        expirationDate: expired,
      });
    }
    const kept = await service.uploadFile(fs.createFile({ text: "keep" }), {
      bucket: "default",
      expirationDate: future,
    });

    violations.clear();
    await rules.runUnit(
      { kind: "job", route: "system.files.purge-deleted" },
      () => jobs.purgeFiles.trigger(),
    );
    violations.expectNone();

    const remaining = await service.fileRepository.findMany({});
    expect(remaining.map((file) => file.id)).toEqual([kept.id]);
    expect(await storage.list("default")).toEqual([kept.blobId]);
    expect(await storage.list("avatars")).toEqual([]);
    expect(await storage.list("exports")).toEqual([]);

    await alepha.stop();
  });

  it("isolates a missing $storage and a failing bucket delete while still purging healthy buckets and throwing", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:", LOG_LEVEL: "error" },
    })
      .with({ provide: FileStorageProvider, use: FlakyStorageProvider })
      .with(AlephaApiFiles)
      .with(MultiBucketStorages);

    const violations = alepha.inject(RuntimeViolationRecorder);
    const rules = alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;

    const jobs = alepha.inject(FileJobs);
    const service = alepha.inject(FileService);
    const dtp = alepha.inject(DateTimeProvider);
    const fs = alepha.inject(FileSystemProvider);
    const storage = alepha.inject(FlakyStorageProvider);

    await alepha.start();

    const expired = dtp.now().subtract(1, "hour").toISOString();
    const missingStorageRow = await service.fileRepository.create({
      blobId: "gone",
      bucket: "removed-storage",
      name: "stuck.txt",
      size: 0,
      mimeType: "text/plain",
      expirationDate: expired,
    });

    const failingBucketRows: string[] = [];
    for (let i = 0; i < 3; i++) {
      const uploaded = await service.uploadFile(
        fs.createFile({ text: `fail-${i}` }),
        { bucket: "exports", expirationDate: expired },
      );
      failingBucketRows.push(uploaded.id);
    }

    for (let i = 0; i < 15; i++) {
      await service.uploadFile(fs.createFile({ text: `ok-${i}` }), {
        bucket: i % 2 === 0 ? "default" : "avatars",
        expirationDate: expired,
      });
    }

    storage.failingBuckets.add("exports");
    const jobErrors: string[] = [];
    alepha.events.on("job:error", ({ error }) => {
      jobErrors.push(String(error?.message));
    });

    violations.clear();
    await rules.runUnit(
      { kind: "job", route: "system.files.purge-deleted" },
      () => jobs.purgeFiles.trigger(),
    );
    violations.expectNone();

    expect(jobErrors).toEqual(["Failed to purge 4 of 19 expired files"]);
    const remaining = await service.fileRepository.findMany({});
    expect(remaining.map((file) => file.id).sort()).toEqual(
      [missingStorageRow.id, ...failingBucketRows].sort(),
    );
    expect(await storage.list("default")).toEqual([]);
    expect(await storage.list("avatars")).toEqual([]);

    await alepha.stop();
  });
});
