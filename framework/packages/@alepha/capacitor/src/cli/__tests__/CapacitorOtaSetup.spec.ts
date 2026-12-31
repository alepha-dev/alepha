import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Alepha } from "alepha";
import { Runner } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { capacitorOptions } from "../atoms/capacitorOptions.ts";
import { AlephaCliCapacitorPlugin } from "../index.ts";
import { CapacitorOtaSetup } from "../services/CapacitorOtaSetup.ts";
import { WindowsMemoryFileSystemProvider } from "./memoryProject.ts";

const ROOT = "/app";

/**
 * What `alepha init --preset saas` writes that init --ota edits, plus the
 * capacitor({ ... }) the guide adds.
 */
const saas = {
  "package.json": JSON.stringify({ name: "app", dependencies: {} }),
  "alepha.config.ts": `import { capacitor } from "@alepha/capacitor/cli";
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  plugins: [
    capacitor({
      appId: "dev.example.app",
      appName: "App",
      scheme: "app",
    }),
  ],
});
`,
  "src/main.server.ts": `import { Alepha, run } from "alepha";

import { ApiModule } from "./api/index.ts";
import { WebModule } from "./web/index.ts";

const alepha = Alepha.create();

alepha.with(ApiModule);
alepha.with(WebModule);

run(alepha);
`,
  "src/main.browser.ts": `import { Alepha, run } from "alepha";

import { WebModule } from "./web/index.ts";

const alepha = Alepha.create();

alepha.with(WebModule);

run(alepha);
`,
  "src/web/index.ts": `import { AccountDialog } from "@alepha/ui/account";
import { AdminRouter } from "@alepha/ui/admin";
import { $module } from "alepha";

import { AppRouter } from "./AppRouter.ts";

export const WebModule = $module({
  name: "app.web",
  services: [AppRouter, AccountDialog, AdminRouter],
});
`,
  ".gitignore": "node_modules\n",
  ".env.example": "APP_SECRET=\n",
};

const setup = async (
  files: Record<string, string> = saas,
  provider: typeof MemoryFileSystemProvider = MemoryFileSystemProvider,
) => {
  const alepha = Alepha.create()
    .with({ provide: FileSystemProvider, use: provider })
    .with({ provide: ShellProvider, use: MemoryShellProvider })
    .with(AlephaCliCapacitorPlugin);
  alepha.store.set(capacitorOptions, {
    appId: "dev.example.app",
    appName: "App",
    scheme: "app",
  });
  const fs = alepha.inject(provider);
  for (const [path, content] of Object.entries(files)) {
    await fs.writeFile(`${ROOT}/${path}`, content);
  }
  const setupService = alepha.inject(CapacitorOtaSetup);
  const runner = alepha.inject(Runner);
  const read = (path: string) => fs.readTextFile(`${ROOT}/${path}`);
  return {
    alepha,
    fs,
    shell: alepha.inject(MemoryShellProvider),
    read,
    run: () => setupService.run({ root: ROOT, run: runner.run }),
  };
};

describe("alepha capacitor init --ota", () => {
  it("wires the server, the device client, the admin and the keys", async ({
    expect,
  }) => {
    const { read, run, fs, shell } = await setup();
    await run();

    expect(
      shell.wasCalledMatching(
        new RegExp(
          `@capgo/capacitor-updater@${CapacitorOtaSetup.UPDATER_VERSION}`,
        ),
      ),
    ).toBe(true);
    expect(await read("alepha.config.ts")).toContain(
      'ota: { publicKey: "ota-public.pem" },',
    );
    const server = await read("src/main.server.ts");
    expect(server).toContain(
      'import { AlephaCapacitorOtaApi } from "@alepha/capacitor/ota-api";',
    );
    expect(server).toMatch(
      /alepha\.with\(WebModule\);\nalepha\.with\(AlephaCapacitorOtaApi\);/,
    );
    const browser = await read("src/main.browser.ts");
    // The device client after core, both before the app's modules.
    expect(browser).toMatch(
      /alepha\.with\(AlephaCapacitor\);\nalepha\.with\(AlephaCapacitorOta\);\nalepha\.with\(WebModule\);/,
    );
    expect(await read("src/web/index.ts")).toContain(
      "services: [AppRouter, AccountDialog, AdminRouter, OtaAdminRouter]",
    );
    expect(await read(".gitignore")).toContain("/.ota/");
    expect(await read(".env.example")).toContain("OTA_DOWNLOAD_SECRET=");

    const publicKey = await read("ota-public.pem");
    const privateKey = await read(".ota/signing-key.pem");
    expect(publicKey).toContain("BEGIN RSA PUBLIC KEY");
    expect(privateKey).toContain("BEGIN RSA PRIVATE KEY");
    expect((await fs.stat(`${ROOT}/.ota/signing-key.pem`)).mode).toBe(0o600);

    // The private key reaches nothing that ships or that git keeps.
    const native = await read("capacitor.config.ts");
    expect(native).toContain("allowManualBundleError: true");
    expect(native).not.toContain("PRIVATE");
    for (const path of [
      "alepha.config.ts",
      "src/main.server.ts",
      "src/main.browser.ts",
      ".env.example",
    ]) {
      expect(await read(path)).not.toContain("PRIVATE");
    }
  });

  it("links the updater into the native projects init already made", async ({
    expect,
  }) => {
    // Seen on a fresh app: without it, Package.swift gained the plugin only
    // at the next dev run, changing the tree under the developer.
    const { fs, run, shell } = await setup({
      ...saas,
      "ios/App/CapApp-SPM/Package.swift": "// swift",
    });
    await run();
    expect(shell.wasCalledMatching(/cap update ios/)).toBe(true);
    expect(shell.wasCalledMatching(/cap update android/)).toBe(false);
    expect(await fs.exists(`${ROOT}/android`)).toBe(false);
  });

  it("changes nothing on a second run, keys included", async ({ expect }) => {
    const { read, run } = await setup();
    await run();
    const before = {
      config: await read("alepha.config.ts"),
      server: await read("src/main.server.ts"),
      browser: await read("src/main.browser.ts"),
      web: await read("src/web/index.ts"),
      gitignore: await read(".gitignore"),
      env: await read(".env.example"),
      publicKey: await read("ota-public.pem"),
      privateKey: await read(".ota/signing-key.pem"),
    };
    await run();
    expect({
      config: await read("alepha.config.ts"),
      server: await read("src/main.server.ts"),
      browser: await read("src/main.browser.ts"),
      web: await read("src/web/index.ts"),
      gitignore: await read(".gitignore"),
      env: await read(".env.example"),
      publicKey: await read("ota-public.pem"),
      privateKey: await read(".ota/signing-key.pem"),
    }).toEqual(before);
  });

  it("refuses a custom entry before writing anything, with the patch", async ({
    expect,
  }) => {
    const { read, run, fs } = await setup({
      ...saas,
      "src/main.server.ts": "export default createMyServer();\n",
    });
    await expect(run()).rejects.toThrow(
      /src\/main\.server\.ts: not an entry built as[\s\S]*alepha\.with\(AlephaCapacitorOtaApi\);/,
    );
    expect(await read("alepha.config.ts")).toBe(saas["alepha.config.ts"]);
    expect(await fs.exists(`${ROOT}/ota-public.pem`)).toBe(false);
  });

  it("never mints a new pair over an existing private key", async ({
    expect,
  }) => {
    const { run } = await setup({ ...saas, ".ota/signing-key.pem": "kept" });
    await expect(run()).rejects.toThrow(/restore the public key from git/);
  });

  it("leaves an app without an admin with the API only", async ({ expect }) => {
    const { read, run } = await setup({
      ...saas,
      "src/web/index.ts": saas["src/web/index.ts"].replace(", AdminRouter", ""),
    });
    await run();
    expect(await read("src/web/index.ts")).not.toContain("OtaAdminRouter");
    expect(await read("src/main.server.ts")).toContain("AlephaCapacitorOtaApi");
  });

  it("puts ota inside a capacitor({ ... }) call written on one line", async ({
    expect,
  }) => {
    const { read, run } = await setup({
      ...saas,
      "alepha.config.ts": `import { capacitor } from "@alepha/capacitor/cli";
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  plugins: [capacitor({ appId: "dev.example.app", appName: "App", scheme: "app" })],
});
`,
    });
    await run();
    expect(await read("alepha.config.ts")).toContain(
      'plugins: [capacitor({ ota: { publicKey: "ota-public.pem" }, appId: "dev.example.app", appName: "App", scheme: "app" })],',
    );
  });

  it("wires a capacitor({ ... }) call that an ota: after it does not belong to", async ({
    expect,
  }) => {
    const config = saas["alepha.config.ts"].replace(
      "  ],\n",
      "    // ota: later\n    other({ ota: true }),\n  ],\n",
    );
    const { read, run } = await setup({ ...saas, "alepha.config.ts": config });
    await run();
    expect(await read("alepha.config.ts")).toContain(
      `    capacitor({
      ota: { publicKey: "ota-public.pem" },
      appId: "dev.example.app",`,
    );
  });

  it("makes only the parent directories on Windows, where paths use backslashes", async ({
    expect,
  }) => {
    const { fs, run } = await setup(saas, WindowsMemoryFileSystemProvider);
    await run();
    const made = (fs as WindowsMemoryFileSystemProvider).made;
    expect(new Set(made)).toEqual(
      new Set(["\\app", "\\app\\.ota", "\\app\\src", "\\app\\src\\web"]),
    );
  });

  it("pins UPDATER_VERSION within package.json peerDependencies and devDependencies caret range (#Q5735)", ({
    expect,
  }) => {
    const pkg = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../../package.json"),
        "utf8",
      ),
    ) as {
      devDependencies: Record<string, string>;
      peerDependencies: Record<string, string>;
    };
    const parse = (v: string) =>
      v
        .replace(/^\^/, "")
        .split(".")
        .map((n) => Number.parseInt(n, 10));
    const satisfiesCaret = (version: string, range: string) => {
      const [vMaj, vMin, vPat] = parse(version);
      const [rMaj, rMin, rPat] = parse(range);
      if (vMaj !== rMaj) return false;
      if (vMin !== rMin) return vMin > rMin;
      return vPat >= rPat;
    };

    const pinned = CapacitorOtaSetup.UPDATER_VERSION;
    expect(pinned.startsWith("9.")).toBe(true);
    expect(
      satisfiesCaret(pinned, pkg.peerDependencies[CapacitorOtaSetup.UPDATER]),
    ).toBe(true);
    expect(
      satisfiesCaret(pinned, pkg.devDependencies[CapacitorOtaSetup.UPDATER]),
    ).toBe(true);
  });
});
