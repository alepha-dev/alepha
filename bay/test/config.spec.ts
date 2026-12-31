import { describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import { JsonFile } from "../src/config/JsonFile.ts";
import { StateStore } from "../src/config/StateStore.ts";
import {
  deletePath,
  getPath,
  parseValue,
  setPath,
} from "../src/helpers/colonPath.ts";
import { parseDuration } from "../src/helpers/duration.ts";

async function folder() {
  return mkdtemp(join(tmpdir(), "bay-config-"));
}

function store(platform: NodeJS.Platform = "linux") {
  const config = Alepha.create().inject(ConfigStore);
  config.platform = platform;
  return config;
}

describe("colon paths", () => {
  it("gets, sets and deletes nested keys without mutating", () => {
    const root = { apps: { proxy: { port: 1 } } };
    const next = setPath(root, "apps:proxy:bind", "0.0.0.0");
    expect(root.apps.proxy).toEqual({ port: 1 });
    expect(getPath(next, "apps:proxy")).toEqual({ port: 1, bind: "0.0.0.0" });
    expect(getPath(next, "apps:nope:x")).toBeUndefined();
    expect(deletePath(next, "apps:proxy:bind")).toEqual(root);
  });

  it("drops sections a delete leaves empty", () => {
    expect(deletePath({ a: { b: { c: 1 } }, d: 2 }, "a:b:c")).toEqual({ d: 2 });
  });

  it("refuses to descend into a value, and an empty segment", () => {
    expect(() => setPath({ a: 1 }, "a:b", 2)).toThrow("holds a value");
    expect(() => setPath({}, "a::b", 2)).toThrow("is not a key");
  });

  it("reads JSON values and keeps other text a string", () => {
    expect(parseValue("true")).toBe(true);
    expect(parseValue("8080")).toBe(8080);
    expect(parseValue('["a"]')).toEqual(["a"]);
    expect(parseValue("null")).toBeNull();
    expect(parseValue("https://lore.alepha.app")).toBe(
      "https://lore.alepha.app",
    );
  });
});

describe("parseDuration", () => {
  it("reads a number and a unit only", () => {
    expect(parseDuration("1m")).toBe(60_000);
    expect(parseDuration("30s")).toBe(30_000);
    expect(parseDuration("2h")).toBe(7_200_000);
    expect(parseDuration("60")).toBeUndefined();
    expect(parseDuration("1 minute")).toBeUndefined();
  });
});

describe("JsonFile", () => {
  it("writes 0600 in a 0700 folder, atomically, and reads it back", async () => {
    const dir = await folder();
    try {
      const path = join(dir, "nested", "config.json");
      await JsonFile.write(path, { a: 1 });
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir, "nested"))).mode & 0o777).toBe(0o700);
      expect(await JsonFile.read(path)).toEqual({ a: 1 });
      await JsonFile.write(path, { a: 2 });
      expect(await JsonFile.read(path)).toEqual({ a: 2 });
      expect(await JsonFile.read(join(dir, "missing.json"))).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("names the file of a broken JSON document", async () => {
    const dir = await folder();
    try {
      const path = join(dir, "config.json");
      await writeFile(path, "{ nope");
      await expect(JsonFile.read(path)).rejects.toThrow(
        "config.json is not valid JSON",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("ConfigStore", () => {
  it("fills every default from an empty file", () => {
    const config = store().parse({});
    expect(config.metrics).toEqual({
      enabled: true,
      interval: "1m",
      units: [],
    });
    expect(config.apps.proxy).toEqual({ bind: "127.0.0.1", port: 8080 });
    expect(config.apps.ingress.mode).toBe("none");
    expect(config.runners.concurrency).toEqual({ write: 1, read: 8, chat: 4 });
    expect(config.runners.copilotHost).toBeNull();
    expect(config.runners.docker).toBe(false);
    expect(config).not.toHaveProperty("version");
  });

  it("keeps a key a newer Bay wrote", () => {
    expect(store().parse({ apps: { future: 1 } }).apps).toHaveProperty(
      "future",
      1,
    );
  });

  it("sets through a shorthand and validates before writing", async () => {
    const dir = await folder();
    try {
      const path = join(dir, "config.json");
      const config = store();
      await config.set(path, "apps", true);
      expect(await JsonFile.read(path)).toEqual({ apps: { enabled: true } });
      await expect(config.set(path, "apps:proxy:port", "nope")).rejects.toThrow(
        "apps:proxy:port",
      );
      await expect(config.set(path, "metrics:interval", "60")).rejects.toThrow(
        "metrics:interval",
      );
      // The refused values left the file alone.
      expect(await JsonFile.read(path)).toEqual({ apps: { enabled: true } });
      await config.del(path, "apps");
      expect(await JsonFile.read(path)).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses apps on macOS and a root runner user", () => {
    expect(() => store("darwin").parse({ apps: { enabled: true } })).toThrow(
      "Linux only",
    );
    expect(
      store("darwin").parse({ runners: { enabled: true, user: "me" } }).runners
        .enabled,
    ).toBe(true);
    expect(() => store().parse({ runners: { user: "root" } })).toThrow(
      "never runs as root",
    );
  });

  it("masks secrets unless asked, wherever they sit", () => {
    const config = store();
    const parsed = config.parse({
      lore: { token: "mch_live_abcdef" },
      apps: { backup: { secretAccessKey: "s3cr3t-key" } },
    });
    const masked = config.mask(parsed) as typeof parsed;
    expect(masked.lore.token).toBe("mch_…");
    expect(masked.apps.backup.secretAccessKey).toBe("s3cr…");
    expect(config.mask("mch_live_abcdef", "lore:token")).toBe("mch_…");
    expect(config.mask(8080, "apps:proxy:port")).toBe(8080);
  });

  it("tells listeners on a reload that changed something, and keeps a valid config on a bad one", async () => {
    const dir = await folder();
    try {
      const path = join(dir, "config.json");
      const config = store();
      await config.load(path);
      const heard: string[] = [];
      config.onChange((next) => {
        heard.push(next.metrics.interval);
      });
      await config.reload();
      expect(heard).toEqual([]);
      await config.set(path, "metrics:interval", "5m");
      await config.reload();
      expect(heard).toEqual(["5m"]);
      await writeFile(path, JSON.stringify({ metrics: { interval: 3 } }));
      await expect(config.reload()).rejects.toThrow("metrics:interval");
      expect(config.current.metrics.interval).toBe("5m");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("StateStore", () => {
  it("persists updates, and holds them in memory while frozen", async () => {
    const dir = await folder();
    try {
      const path = join(dir, "state.json");
      const state = Alepha.create().inject(StateStore);
      await state.load(path);
      await state.update((it) => {
        it.version = "1.0.0";
      });
      expect(JSON.parse(await readFile(path, "utf8")).version).toBe("1.0.0");
      state.freeze();
      await state.update((it) => {
        it.version = "2.0.0";
      });
      expect(JSON.parse(await readFile(path, "utf8")).version).toBe("1.0.0");
      expect(state.current.version).toBe("2.0.0");
      await state.thaw();
      expect(JSON.parse(await readFile(path, "utf8")).version).toBe("2.0.0");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("closes once its queued writes land, each as it was queued, and writes nothing after until loaded again", async () => {
    const dir = await folder();
    try {
      const path = join(dir, "state.json");
      const state = Alepha.create().inject(StateStore);
      await state.load(path);
      const onDisk = async () => JSON.parse(await readFile(path, "utf8"));
      const queued = state.update((it) => {
        it.version = "1.0.0";
      });
      const closing = state.close();
      await state.update((it) => {
        it.machineId = "0193a9c2-6c55-7000-8000-000000000001";
      });
      await closing;
      await queued;
      expect((await onDisk()).version).toBe("1.0.0");
      expect((await onDisk()).machineId).toBeUndefined();
      expect(state.current.machineId).toBeDefined();

      // A frozen store closed by the stop of a handoff writes nothing on thaw.
      state.freeze();
      await state.thaw();
      expect((await onDisk()).machineId).toBeUndefined();

      // The next start loads it again, and writes resume.
      await state.load(path);
      await state.update((it) => {
        it.version = "2.0.0";
      });
      expect((await onDisk()).version).toBe("2.0.0");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("starts empty from a state file it cannot read", async () => {
    const dir = await folder();
    try {
      const path = join(dir, "state.json");
      await writeFile(path, JSON.stringify({ machineId: "not-a-uuid" }));
      const state = Alepha.create().inject(StateStore);
      expect((await state.load(path)).machineId).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
