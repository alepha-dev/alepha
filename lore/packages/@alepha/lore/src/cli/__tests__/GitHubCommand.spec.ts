import { generateKeyPairSync } from "node:crypto";

import { Alepha } from "alepha";
import {
  CliProvider,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { GitHubCommand } from "../commands/GitHubCommand.ts";

/**
 * `lore github rotate`: each secret is read from a file, sent once, and never
 * printed.
 */
describe("lore github rotate", () => {
  const create = () => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: "k",
        LORE_URL: "https://lore.test",
        HOME: "/nonexistent",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider });
    const printed = alepha.inject(MemoryOutputProvider).lines;
    const sent: unknown[] = [];
    const command = alepha.inject(GitHubCommand);
    Object.assign(command as unknown as Record<string, unknown>, {
      admin: {
        rotateGitHubApp: async (request: unknown) => {
          sent.push(request);
          return {};
        },
      },
    });
    const run = async (argv: string) => {
      await alepha.inject(CliProvider).run(command.rotate, { argv });
    };
    return { fs: alepha.inject(FileSystemProvider), run, printed, sent };
  };

  it("sends a real RSA key and secrets over 255 characters, each from its file (#Q6123)", async ({
    expect,
  }) => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
    });
    const secret = "s".repeat(300);
    const { fs, run, printed, sent } = create();
    await fs.writeFile("/secrets/key.pem", privateKey);
    await fs.writeFile("/secrets/webhook", `${secret}w\n`);
    await fs.writeFile("/secrets/client", `${secret}c\n`);

    await run(
      "--private-key @/secrets/key.pem --webhook-secret @/secrets/webhook --client-secret @/secrets/client",
    );

    expect(sent).toEqual([
      {
        body: {
          privateKey: privateKey.trim(),
          webhookSecret: `${secret}w`,
          clientSecret: `${secret}c`,
        },
      },
    ]);
    expect(printed.join("\n")).toBe(
      "Rotated: privateKey, webhookSecret, clientSecret",
    );
  });
});
