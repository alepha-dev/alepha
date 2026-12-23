import type { networkInterfaces } from "node:os";

import { Alepha } from "alepha";
import {
  type AppEntry,
  AppEntryProvider,
  type DevServerOptions,
  ViteDevServerProvider,
} from "alepha/cli";
import { CliProvider } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { capacitorOptions } from "../atoms/capacitorOptions.ts";
import { CapacitorCommand } from "../commands/CapacitorCommand.ts";
import { AlephaCliCapacitorPlugin } from "../index.ts";
import { CapacitorDev } from "../services/CapacitorDev.ts";
import { LinkedManifests } from "../services/LinkedManifests.ts";
import { NativeGuard } from "../services/NativeGuard.ts";
import {
  LINKED_MANIFEST,
  linkPlugin,
  REWRITTEN_MANIFEST,
  seedNativeProject,
  WorkspaceLinkedManifests,
} from "./memoryProject.ts";

const ROOT = "/app";
const PLIST = `${ROOT}/ios/App/App/Info.plist`;
const MANIFEST = `${ROOT}/android/app/src/main/AndroidManifest.xml`;
const NETWORK = `${ROOT}/android/app/src/main/res/xml/network_security_config.xml`;
const NETWORK_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <debug-overrides>
        <trust-anchors>
            <certificates src="user" />
        </trust-anchors>
    </debug-overrides>
</network-security-config>
`;

/**
 * The dev server, recorded instead of started.
 */
class RecordingDevServer extends ViteDevServerProvider {
  public inits: DevServerOptions[] = [];
  public closed = false;

  public override async init(options: DevServerOptions): Promise<Alepha> {
    this.inits.push(options);
    return {} as Alepha;
  }

  public override async start(): Promise<void> {}

  public override async close(): Promise<void> {
    this.closed = true;
  }
}

class FakeAppEntryProvider extends AppEntryProvider {
  public override async getAppEntry(root: string): Promise<AppEntry> {
    return { root, server: "src/main.server.ts" };
  }
}

/**
 * A Mac with the network interfaces a spec describes, which also keeps what
 * Info.plist said while the app was running.
 */
class TestCapacitorDev extends CapacitorDev {
  public lan: Record<string, string> = { en0: "192.168.1.48" };
  public plistDuringRun?: string;
  public networkPath = NETWORK;
  public networkDuringRun?: string;

  /**
   * What `cap run --url` leaves behind, played before it answers.
   */
  public leave?: () => Promise<void>;

  protected override hostPlatform(): NodeJS.Platform {
    return "darwin";
  }

  protected override interfaces(): ReturnType<typeof networkInterfaces> {
    const result: ReturnType<typeof networkInterfaces> = {
      lo0: [
        {
          address: "127.0.0.1",
          family: "IPv4",
          internal: true,
          netmask: "255.0.0.0",
          mac: "00:00:00:00:00:00",
          cidr: "127.0.0.1/8",
        },
      ],
    };
    for (const [name, address] of Object.entries(this.lan)) {
      result[name] = [
        {
          address,
          family: "IPv4",
          internal: false,
          netmask: "255.255.255.0",
          mac: "00:00:00:00:00:01",
          cidr: `${address}/24`,
        },
      ];
    }
    return result;
  }

  public keep(root: string, id: string, port: number): () => void {
    return this.keepReverse(root, { id, name: id, virtual: true }, port);
  }

  protected override async runOnDevice(
    ...args: Parameters<CapacitorDev["runOnDevice"]>
  ): Promise<void> {
    this.plistDuringRun = await this.fs.readTextFile(PLIST);
    if (await this.fs.exists(this.networkPath)) {
      this.networkDuringRun = await this.fs.readTextFile(this.networkPath);
    }
    await this.leave?.();
    await super.runOnDevice(...args);
  }
}

const targets = (list: Array<{ id: string; name: string }>) =>
  JSON.stringify(list);

const setup = async (
  list = [{ id: "phone-1", name: "iPhone 15" }],
  platform: "ios" | "android" = "ios",
) => {
  const alepha = Alepha.create()
    .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
    .with({ provide: ShellProvider, use: MemoryShellProvider })
    .with({ provide: ViteDevServerProvider, use: RecordingDevServer })
    .with({ provide: AppEntryProvider, use: FakeAppEntryProvider })
    .with({ provide: CapacitorDev, use: TestCapacitorDev })
    .with({ provide: LinkedManifests, use: WorkspaceLinkedManifests })
    .with(AlephaCliCapacitorPlugin);
  alepha.store.set(capacitorOptions, {
    appId: "dev.alepha.mobile",
    appName: "Mobile",
    scheme: "mobile",
    apiUrl: "https://api.test",
  });
  const fs = alepha.inject(MemoryFileSystemProvider);
  const shell = alepha.inject(MemoryShellProvider);
  await seedNativeProject(fs, ROOT);
  shell.configure({
    outputs: { [`yarn cap run ${platform} --list --json`]: targets(list) },
  });
  const cli = alepha.inject(CliProvider);
  const cmd = alepha.inject(CapacitorCommand);
  return {
    alepha,
    fs,
    shell,
    server: alepha.inject(RecordingDevServer),
    dev: alepha.inject(TestCapacitorDev),
    run: (argv: string) => cli.run(cmd.dev, { argv, root: ROOT }),
  };
};

describe("alepha capacitor dev", () => {
  it("serves the LAN with the shell's public config in dev mode", async ({
    expect,
  }) => {
    const { server, run } = await setup();

    await run("ios");

    const [options] = server.inits;
    expect(options.host).toBe("0.0.0.0");
    expect(options.displayHost).toBe("192.168.1.48");
    expect(
      JSON.parse(options.define?.__ALEPHA_CAPACITOR__ ?? "{}"),
    ).toMatchObject({
      mode: "dev",
      apiUrl: "https://api.test",
      scheme: "mobile",
    });
    expect(server.closed).toBe(true);
  });

  it("has the pages served as the shell serves them, with its viewport", async ({
    expect,
  }) => {
    const { server, run } = await setup();

    await run("ios");

    expect(server.inits[0].shell?.viewport).toContain("viewport-fit=cover");
  });

  it("gives cap run a config and a web directory on a checkout never synced", async ({
    expect,
  }) => {
    const { fs, dev, run } = await setup();
    const index = `${ROOT}/dist-capacitor/public/index.html`;
    let during: string | undefined;
    dev.leave = async () => {
      during = await fs.readTextFile(index);
      expect(await fs.exists(`${ROOT}/capacitor.config.ts`)).toBe(true);
    };

    await run("ios");

    expect(during).toContain("dev server");
  });

  it("keeps the shell a sync built", async ({ expect }) => {
    const { fs, run } = await setup();
    const index = `${ROOT}/dist-capacitor/public/index.html`;
    await fs.writeFile(index, "<html>built</html>");

    await run("ios");

    expect(fs.getFileContent(index)).toBe("<html>built</html>");
  });

  it("puts back the Swift manifest of a plugin of the workspace, after a crash with --restore", async ({
    expect,
  }) => {
    const { alepha, fs, dev, run } = await setup();
    const manifests = alepha.inject(WorkspaceLinkedManifests);
    await linkPlugin(fs, manifests);
    dev.leave = async () => {
      await fs.writeFile(LINKED_MANIFEST, REWRITTEN_MANIFEST);
    };

    await run("ios");
    expect(fs.getFileContent(LINKED_MANIFEST)).toBe("// as committed");

    // Killed while the app ran.
    await manifests.keep(ROOT);
    await fs.writeFile(LINKED_MANIFEST, REWRITTEN_MANIFEST);
    await run("--restore");
    expect(fs.getFileContent(LINKED_MANIFEST)).toBe("// as committed");
  });

  it("lets --api name the API instead of the configured one", async ({
    expect,
  }) => {
    const { server, run } = await setup();

    await run("ios --api http://192.168.1.48:3313");

    expect(
      JSON.parse(server.inits[0].define?.__ALEPHA_CAPACITOR__ ?? "{}").apiUrl,
    ).toBe("http://192.168.1.48:3313");
  });

  it("names the dev server as the API when none is configured", async ({
    expect,
  }) => {
    // The native session is scoped by its API origin: the shell needs one.
    const { alepha, server, run } = await setup();
    alepha.store.set(capacitorOptions, {
      appId: "dev.alepha.mobile",
      appName: "Mobile",
      scheme: "mobile",
    });

    await run("ios");

    expect(
      JSON.parse(server.inits[0].define?.__ALEPHA_CAPACITOR__ ?? "{}").apiUrl,
    ).toBe("http://192.168.1.48:5173");
  });

  it("runs cap run --url on the target, at the LAN host and the dev port", async ({
    expect,
  }) => {
    const { shell, run } = await setup();

    await run("ios");

    expect(
      shell.wasCalled(
        "yarn cap run ios --url http://192.168.1.48:5173 --target phone-1",
      ),
    ).toBe(true);
    const runCall = shell.calls.find((c) => c.argv?.includes("run"));
    expect(runCall?.argv).toEqual([
      "yarn",
      "cap",
      "run",
      "ios",
      "--url",
      "http://192.168.1.48:5173",
      "--target",
      "phone-1",
    ]);
  });

  it("passes special-character target IDs via argv array and rejects XML-unsafe Android dev hosts (#Q5735)", async ({
    expect,
  }) => {
    const { shell, run } = await setup([
      { id: "device; rm -rf /", name: "Weird Phone" },
    ]);

    await run("ios");

    const runCall = shell.calls.find(
      (c) => c.argv && c.argv[2] === "run" && c.argv.includes("--url"),
    );
    expect(runCall?.argv).toEqual([
      "yarn",
      "cap",
      "run",
      "ios",
      "--url",
      "http://192.168.1.48:5173",
      "--target",
      "device; rm -rf /",
    ]);

    const android = await setup(
      [{ id: "pixel-1", name: "Pixel 9" }],
      "android",
    );
    await android.fs.writeFile(
      MANIFEST,
      (android.fs.getFileContent(MANIFEST) ?? "").replace(
        "<application",
        '<application android:networkSecurityConfig="@xml/network_security_config"',
      ),
    );
    await android.fs.writeFile(NETWORK, NETWORK_CONFIG);
    await expect(
      android.run("android --host 1.2.3.4</domain><domain>evil.com"),
    ).rejects.toThrow(/Invalid development host/i);
  });

  it("uses localhost for a simulator, and changes nothing native", async ({
    expect,
  }) => {
    const { fs, shell, dev, run } = await setup([
      { id: "sim-1", name: "iPhone 17 (simulator)" },
    ]);
    const before = fs.getFileContent(PLIST);

    await run("ios");

    expect(
      shell.wasCalled(
        "yarn cap run ios --url http://localhost:5173 --target sim-1",
      ),
    ).toBe(true);
    expect(dev.plistDuringRun).toBe(before);
  });

  it("treats a running Android emulator as virtual, and reverses the dev port while it runs", async ({
    expect,
  }) => {
    // cap lists it among the devices, named after its hardware, and forwards
    // nothing: the emulator's localhost is its own until adb reverses it.
    const { shell, run } = await setup(
      [{ id: "emulator-5554", name: "Google sdk_gphone64_arm64" }],
      "android",
    );

    await run("android");

    const commands = shell.calls.map((call) => call.command);
    const launch = commands.indexOf(
      "yarn cap run android --url http://localhost:5173 --target emulator-5554 --forwardPorts 5173:5173",
    );
    const remove = commands.indexOf(
      "adb -s emulator-5554 reverse --remove tcp:5173",
    );
    expect(launch).toBeGreaterThanOrEqual(0);
    expect(remove).toBeGreaterThan(launch);
  });

  it("keeps the emulator's reverse alive while the app runs", async ({
    expect,
  }) => {
    // adb drops every reverse when its connection to the emulator resets.
    const { shell, dev, alepha } = await setup(
      [{ id: "emulator-5554", name: "Google sdk_gphone64_arm64" }],
      "android",
    );
    const dateTime = alepha.inject(DateTimeProvider);
    dateTime.pause();
    const stop = dev.keep("/app", "emulator-5554", 5173);

    await dateTime.travel([11, "seconds"]);
    const reasserted = shell.calls.filter(
      (call) =>
        call.command === "adb -s emulator-5554 reverse tcp:5173 tcp:5173",
    ).length;
    stop();
    await dateTime.travel([20, "seconds"]);

    expect(reasserted).toBeGreaterThanOrEqual(2);
    expect(
      shell.calls.filter(
        (call) =>
          call.command === "adb -s emulator-5554 reverse tcp:5173 tcp:5173",
      ).length,
    ).toBe(reasserted);
  });

  it("allows local networking on an iOS device while it runs, and puts Info.plist back", async ({
    expect,
  }) => {
    const { fs, dev, run } = await setup();
    const before = fs.getFileContent(PLIST);

    await run("ios");

    expect(dev.plistDuringRun).toContain("<key>NSAllowsLocalNetworking</key>");
    expect(fs.getFileContent(PLIST)).toBe(before);
    expect(await fs.exists(`${ROOT}/.capacitor-dev.json`)).toBe(false);
  });

  it("allows cleartext to the dev host in an Android network security config while it runs, and puts it back", async ({
    expect,
  }) => {
    // A network security config that does not allow plain HTTP makes the
    // WebView refuse the dev server.
    const { fs, dev, run } = await setup(
      [{ id: "38251JEHN04224", name: "Google Pixel 7a" }],
      "android",
    );
    await fs.writeFile(
      MANIFEST,
      (fs.getFileContent(MANIFEST) ?? "").replace(
        "<application",
        '<application android:networkSecurityConfig="@xml/network_security_config"',
      ),
    );
    await fs.writeFile(NETWORK, NETWORK_CONFIG);

    await run("android");

    expect(dev.networkDuringRun).toContain(
      '<domain-config cleartextTrafficPermitted="true">\n        <domain includeSubdomains="false">192.168.1.48</domain>',
    );
    expect(dev.networkDuringRun).toContain("<debug-overrides>");
    expect(fs.getFileContent(NETWORK)).toBe(NETWORK_CONFIG);
    expect(await fs.exists(`${ROOT}/.capacitor-dev.json`)).toBe(false);
  });

  it("leaves an Android app without a network security config alone", async ({
    expect,
  }) => {
    const { fs, dev, run } = await setup(
      [{ id: "38251JEHN04224", name: "Google Pixel 7a" }],
      "android",
    );
    const manifest = fs.getFileContent(MANIFEST);

    await run("android");

    expect(dev.networkDuringRun).toBeUndefined();
    expect(fs.getFileContent(MANIFEST)).toBe(manifest);
    expect(await fs.exists(`${ROOT}/.capacitor-dev.json`)).toBe(false);
  });

  // `cap run --url` reverts its own edits only once the app runs: a Ctrl+C
  // during the Gradle build leaves them in files that are checked in (#Q6092).
  it("puts back what an interrupted cap run left in the Android project", async ({
    expect,
  }) => {
    const { fs, dev, run } = await setup(
      [{ id: "38251JEHN04224", name: "Google Pixel 7a" }],
      "android",
    );
    const manifest = fs.getFileContent(MANIFEST) ?? "";
    // Somebody's own edit, made while the command ran: it stays.
    const mine = manifest.replace("</manifest>", "<!-- mine -->\n</manifest>");
    dev.leave = async () => {
      await fs.writeFile(
        MANIFEST,
        mine
          .replace(
            "<application",
            '<application android:networkSecurityConfig="@xml/network_security_config"',
          )
          .replace(
            "</manifest>",
            '    <!-- capacitor:local-network -->\n    <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />\n</manifest>',
          ),
      );
      await fs.writeFile(
        NETWORK,
        '<network-security-config>\n    <!-- capacitor:cleartext created ref -->\n    <base-config cleartextTrafficPermitted="true" />\n</network-security-config>\n',
      );
    };

    await run("android");

    expect(fs.getFileContent(MANIFEST)).toBe(mine);
    expect(await fs.exists(NETWORK)).toBe(false);
    expect(await fs.exists(`${ROOT}/.capacitor-dev.json`)).toBe(false);
  });

  it("leaves the Android project alone when cap run reverted its own edits", async ({
    expect,
  }) => {
    const { fs, dev, run } = await setup(
      [{ id: "38251JEHN04224", name: "Google Pixel 7a" }],
      "android",
    );
    const edited = `${fs.getFileContent(MANIFEST)}<!-- mine -->\n`;
    dev.leave = async () => {
      await fs.writeFile(MANIFEST, edited);
      await fs.writeFile(NETWORK, NETWORK_CONFIG);
    };

    await run("android");

    expect(fs.getFileContent(MANIFEST)).toBe(edited);
    expect(fs.getFileContent(NETWORK)).toBe(NETWORK_CONFIG);
  });

  it("restores the native files when the launch fails", async ({ expect }) => {
    const { fs, shell, run } = await setup();
    const before = fs.getFileContent(PLIST);
    shell.configure({
      errors: {
        "yarn cap run ios --url http://192.168.1.48:5173 --target phone-1":
          "no device",
      },
    });

    await expect(run("ios")).rejects.toThrow();

    expect(fs.getFileContent(PLIST)).toBe(before);
    expect(await fs.exists(`${ROOT}/.capacitor-dev.json`)).toBe(false);
  });

  it("leaves a journal a build refuses, and --restore puts things back", async ({
    expect,
  }) => {
    // What a crash leaves: the edit and its journal, never restored.
    const { alepha, fs, run } = await setup();
    const before = fs.getFileContent(PLIST) ?? "";
    await fs.writeFile(
      `${ROOT}/.capacitor-dev.json`,
      JSON.stringify({ files: { "ios/App/App/Info.plist": before } }),
    );
    await fs.writeFile(PLIST, before.replace("<dict>", "<dict><!-- dev -->"));

    expect(
      await alepha.inject(NativeGuard).inspect(ROOT, ["ios"]),
    ).toContainEqual(expect.stringContaining("--restore"));

    await run("--restore");

    expect(fs.getFileContent(PLIST)).toBe(before);
    expect(await alepha.inject(NativeGuard).inspect(ROOT, ["ios"])).toEqual([]);
  });

  it("leaves in Info.plist nothing a build misses once the journal is gone", async ({
    expect,
  }) => {
    // The journal is gitignored and Info.plist is checked in: a run's edit
    // that gets committed reaches CI with no journal beside it.
    const { alepha, fs, dev, run } = await setup();

    await run("ios");
    await fs.writeFile(PLIST, dev.plistDuringRun ?? "");

    expect(await alepha.inject(NativeGuard).inspect(ROOT, ["ios"])).toEqual([
      expect.stringContaining("NSAllowsLocalNetworking"),
    ]);
  });

  it("leaves in a config of any name nothing a build misses once the journal is gone", async ({
    expect,
  }) => {
    const { alepha, fs, dev, run } = await setup(
      [{ id: "38251JEHN04224", name: "Google Pixel 7a" }],
      "android",
    );
    const renamed = NETWORK.replace("network_security_config", "net_rules");
    dev.networkPath = renamed;
    await fs.writeFile(
      MANIFEST,
      (fs.getFileContent(MANIFEST) ?? "").replace(
        "<application",
        '<application android:networkSecurityConfig="@xml/net_rules"',
      ),
    );
    await fs.writeFile(renamed, NETWORK_CONFIG);

    await run("android");
    await fs.writeFile(renamed, dev.networkDuringRun ?? "");

    expect(await alepha.inject(NativeGuard).inspect(ROOT, ["android"])).toEqual(
      [expect.stringContaining("net_rules.xml permits cleartext")],
    );
  });

  it("refuses several plausible LAN addresses with the list, and none at all", async ({
    expect,
  }) => {
    const { dev, run } = await setup();
    dev.lan = { en0: "192.168.1.48", utun4: "10.8.0.2" };

    await expect(run("ios")).rejects.toThrow(/10\.8\.0\.2/);

    dev.lan = {};
    await expect(run("ios")).rejects.toThrow(/no LAN address/);
  });

  it("takes --host over its own guess", async ({ expect }) => {
    const { shell, dev, run } = await setup();
    dev.lan = { en0: "192.168.1.48", utun4: "10.8.0.2" };

    await run("ios --host 192.168.1.48");

    expect(
      shell.wasCalledMatching(
        /cap run ios --url http:\/\/192\.168\.1\.48:5173 /,
      ),
    ).toBe(true);
  });

  it("needs --target when several devices are there", async ({ expect }) => {
    const { shell, run } = await setup([
      { id: "phone-1", name: "iPhone 15" },
      { id: "sim-1", name: "iPhone 17 (simulator)" },
    ]);

    await expect(run("ios")).rejects.toThrow(/--target/);
    await expect(run("ios --target nope")).rejects.toThrow(/No ios target/);

    await run("ios --target sim-1");
    expect(shell.wasCalledMatching(/--target sim-1/)).toBe(true);
  });

  it("picks a running emulator over the AVD cap also lists for it", async ({
    expect,
  }) => {
    const { shell, run } = await setup(
      [
        { id: "emulator-5554", name: "Google sdk_gphone64_arm64" },
        { id: "Medium_Phone_API_36", name: "Medium Phone API 36 (emulator)" },
      ],
      "android",
    );

    await run("android");

    expect(shell.wasCalledMatching(/--target emulator-5554/)).toBe(true);
  });

  it("never writes a build record", async ({ expect }) => {
    const { fs, run } = await setup();

    await run("ios");

    expect(await fs.exists(`${ROOT}/capacitor.builds.json`)).toBe(false);
  });
});
