import { Alepha } from "alepha";
import { FileTooLargeError } from "alepha/bucket";
import type { ServerRequest, ServerRoute } from "alepha/server";
import { MultipartCapProvider } from "alepha/server/multipart";
import { FileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import {
  $storage,
  AlephaApiFiles,
  FileService,
  FileSettings,
} from "../index.ts";

const MB = 1024 * 1024;

class Buckets {
  docs = $storage({ name: "docs", provider: "memory", maxSize: 5 });
  photos = $storage({ name: "photos", provider: "memory", maxSize: 50 });
}

const uploadRoute = {
  path: "/api/files",
  method: "POST",
} as unknown as ServerRoute;

const requestFor = (bucket: string): ServerRequest =>
  ({ query: { bucket } }) as unknown as ServerRequest;

/**
 * Counts its loads, to tell whether the transport's hook asked for one.
 */
class CountingFileSettings extends FileSettings {
  public loads = 0;

  public override load() {
    this.loads += 1;
    return super.load();
  }
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  }).with({ provide: FileSettings, use: CountingFileSettings });
  alepha.with(AlephaApiFiles);
  const buckets = alepha.inject(Buckets);
  await alepha.start();
  return {
    alepha,
    buckets,
    settings: alepha.inject(FileSettings) as CountingFileSettings,
    caps: alepha.inject(MultipartCapProvider),
    files: alepha.inject(FileService),
    fs: alepha.inject(FileSystemProvider),
  };
};

describe("FileSettings (the api.files parameter)", () => {
  it("leaves every storage at its declared size by default", async ({
    expect,
  }) => {
    const { buckets, caps } = await setup();

    expect(buckets.docs.maxSize).toBe(5);
    expect(buckets.photos.maxSize).toBe(50);
    expect(caps.resolve(requestFor("docs"), uploadRoute)?.maxFileBytes).toBe(
      5 * MB,
    );
  });

  it("lowers one storage's declared size, and never raises it", async ({
    expect,
  }) => {
    const { buckets, caps, settings } = await setup();

    await settings.parameter.set({
      storages: [
        { name: "docs", maxSize: 20 },
        { name: "photos", maxSize: 2 },
      ],
    });

    // A raise is held at the declaration: the transport spends that budget
    // before authentication, so only code may grow it.
    expect(buckets.docs.maxSize).toBe(5);
    expect(buckets.photos.maxSize).toBe(2);
    // The transport's budget follows the lowered size.
    expect(caps.resolve(requestFor("photos"), uploadRoute)?.maxFileBytes).toBe(
      2 * MB,
    );
  });

  it("holds every storage under the app-wide maxFileSize", async ({
    expect,
  }) => {
    const { buckets, settings } = await setup();

    await settings.parameter.set({
      maxFileSize: 10,
      storages: [{ name: "photos", maxSize: 30 }],
    });

    expect(buckets.docs.maxSize).toBe(5);
    expect(buckets.photos.maxSize).toBe(10);
  });

  it("never raises a storage declared smaller than maxFileSize", async ({
    expect,
  }) => {
    const { buckets, settings } = await setup();

    await settings.parameter.set({ maxFileSize: 100 });

    expect(buckets.docs.maxSize).toBe(5);
  });

  it("refuses an upload over the size the parameter sets", async ({
    expect,
  }) => {
    const { files, fs, settings } = await setup();

    await settings.parameter.set({ storages: [{ name: "docs", maxSize: 1 }] });

    const file = fs.createFile({
      arrayBuffer: new Uint8Array(2 * MB).buffer as ArrayBuffer,
      name: "big.bin",
      type: "application/octet-stream",
    });

    await expect(files.uploadFile(file, { bucket: "docs" })).rejects.toThrow(
      FileTooLargeError,
    );
  });

  it("loads the parameter before the transport sizes an upload", async ({
    expect,
  }) => {
    const { alepha, settings } = await setup();

    const before = settings.loads;

    await alepha.events.emit("server:request:before", {
      route: uploadRoute,
      request: { ...requestFor("docs"), body: {}, metadata: {}, headers: {} },
    } as never);
    await alepha.events.emit("server:request:before", {
      route: { path: "/api/elsewhere", method: "POST" },
      request: { ...requestFor("docs"), body: {}, metadata: {}, headers: {} },
    } as never);

    // The upload route loads it, and nothing else pays for it.
    expect(settings.loads - before).toBe(1);
  });
});
