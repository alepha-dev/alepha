import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { AppStore } from "../src/apps/AppStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { stateSchema } from "../src/schemas/stateSchema.ts";
import { StackStore } from "../src/stacks/StackStore.ts";

describe("stateSchema backward and rollback compatibility (#Q5450)", () => {
  it("parses fresh empty state with empty ingress and runners objects", () => {
    const parsed = stateSchema.parse({});
    expect(parsed.apps).toEqual({});
    expect(parsed.stacks).toEqual({});
    expect(parsed.ingress).toEqual({});
    expect(parsed.runners).toEqual({});
    expect(parsed.runtimes).toEqual({ locks: {} });
  });

  it("loads legacy pre-replica apps and older stack records without wiping state.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-state-legacy-"));
    const file = join(dir, "state.json");
    const machineId = "11111111-2222-4333-8444-555555555555";
    try {
      // Legacy fixture: pre-replica AppRecord (hostPort without replicas),
      // unstarted AppRecord (neither hostPort nor replicas), and legacy
      // StackEnvRecord (missing tcp, tcpTls, volumes, backups, stopped, baseDomain).
      await writeFile(
        file,
        JSON.stringify({
          machineId,
          version: "0.35.0",
          apps: {
            "acme/production": {
              name: "acme",
              env: "production",
              domains: ["acme.example.app"],
              release: "2026-10-01-abc123",
              port: 3000,
              hostPort: 31234,
              runtime: "node",
              static: false,
            },
            "acme/staging": {
              name: "acme",
              env: "staging",
              domains: [],
              release: "",
              port: 3001,
              runtime: "node",
              static: false,
            },
          },
          stacks: {
            "crm/staging": {
              stack: "crm",
              env: "staging",
              revision: 2,
              revisions: [
                { number: 2, digests: { web: "ghcr.io/acme/web@sha256:123" } },
              ],
            },
          },
          ingress: {},
          runners: {},
        }),
      );

      const alepha = Alepha.create();
      const state = alepha.inject(StateStore);
      const apps = alepha.inject(AppStore);
      const stacks = alepha.inject(StackStore);

      const loaded = await state.load(file);
      expect(loaded.machineId).toBe(machineId);

      // Pre-replica app record survived and migrates cleanly through AppStore.
      const app = apps.get("acme/production");
      expect(app).toBeDefined();
      expect(app?.replicas).toHaveLength(1);
      expect(app?.replicas?.[0]?.port).toBe(31234);

      const unstarted = apps.get("acme/staging");
      expect(unstarted).toBeDefined();
      expect(unstarted?.replicas).toBeUndefined();

      // Legacy stack record survived with safe empty defaults for newer fields.
      const stack = stacks.get("crm", "staging");
      expect(stack).toBeDefined();
      expect(stack?.revision).toBe(2);
      expect(stack?.tcp).toEqual({});
      expect(stack?.tcpTls).toEqual([]);
      expect(stack?.volumes).toEqual({});
      expect(stack?.routes).toEqual([]);
      expect(stack?.hostPorts).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("preserves unknown fields from a newer Bay version across rollback (.loose())", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-state-rollback-"));
    const file = join(dir, "state.json");
    const machineId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    try {
      const futureState = {
        machineId,
        futureTopLevel: { flag: true },
        lore: {
          connected: true,
          configRevision: 7,
          futureLoreKey: "keep-me",
        },
        upgrade: {
          from: "0.37.0",
          to: "0.99.0",
          at: "2026-12-17T00:00:00Z",
          futureUpgradeHint: "keep-me",
        },
        restart: {
          commandId: "cmd-1",
          at: "2026-12-17T00:00:00Z",
          pid: 1234,
          futureRestartKey: 42,
        },
        apps: {
          "myapp/production": {
            name: "myapp",
            env: "production",
            domains: ["myapp.example.app"],
            release: "r42",
            port: 3000,
            runtime: "bun",
            static: false,
            replicas: [
              {
                index: 1,
                port: 31001,
                container: "bay-myapp-production-blue-1",
                futureReplicaWeight: 100,
              },
            ],
            backup: {
              last: {
                at: "2026-12-17T01:00:00Z",
                key: "myapp-production/db/2026-12-17/manifest.json",
                trigger: "scheduled",
                rawBytes: 1024,
                storedBytes: 512,
                durationMs: 12,
                databases: [
                  {
                    path: "main.db",
                    rawBytes: 1024,
                    integrity: "ok",
                    tables: 3,
                    futureWalPages: 8,
                  },
                ],
                futureFormatMeta: "v2",
              },
              futureBackupFlag: true,
            },
            futureAppField: "survives-rollback",
          },
        },
        stacks: {
          "myapp/production": {
            stack: "myapp",
            env: "production",
            revision: 3,
            revisions: [
              {
                number: 3,
                digests: { db: "postgres@sha256:abc" },
                futureRevTag: "canary",
              },
            ],
            routes: [
              {
                service: "web",
                domain: "myapp.example.app",
                futureRouteMeta: "edge",
              },
            ],
            hostPorts: { "web:3000": 32000 },
            tcp: { "5432": 32001 },
            tcpTls: [],
            volumes: { pgdata: ["db"] },
            futureStackField: "keep-me",
          },
        },
        ingress: {
          mode: "caddy",
          ok: true,
          at: "2026-12-17T00:00:00Z",
          certs: [
            {
              domain: "myapp.example.app",
              issuer: "letsencrypt",
              notAfter: "2027-03-01T00:00:00Z",
              futureCertKey: "ecdsa",
            },
          ],
          futureIngressField: "keep-me",
        },
        runners: {
          user: "bay-runner",
          probedAt: "2026-12-17T00:00:00Z",
          tools: [{ name: "git", found: true, futureToolKey: 1 }],
          futureRunnerField: "keep-me",
        },
      };

      await writeFile(file, JSON.stringify(futureState));
      const alepha = Alepha.create();
      const state = alepha.inject(StateStore);
      const loaded = await state.load(file);

      expect(loaded.machineId).toBe(machineId);
      expect(loaded.futureTopLevel).toEqual({ flag: true });
      expect(loaded.lore.futureLoreKey).toBe("keep-me");
      expect(loaded.upgrade?.futureUpgradeHint).toBe("keep-me");
      expect(loaded.restart?.futureRestartKey).toBe(42);
      expect(loaded.apps["myapp/production"]?.futureAppField).toBe(
        "survives-rollback",
      );
      expect(
        loaded.apps["myapp/production"]?.replicas?.[0]?.futureReplicaWeight,
      ).toBe(100);
      expect(loaded.apps["myapp/production"]?.backup?.futureBackupFlag).toBe(
        true,
      );
      expect(
        loaded.apps["myapp/production"]?.backup?.last?.futureFormatMeta,
      ).toBe("v2");
      expect(loaded.stacks["myapp/production"]?.futureStackField).toBe(
        "keep-me",
      );
      expect(
        loaded.stacks["myapp/production"]?.revisions?.[0]?.futureRevTag,
      ).toBe("canary");
      expect(loaded.ingress.futureIngressField).toBe("keep-me");
      expect(loaded.ingress.certs?.[0]?.futureCertKey).toBe("ecdsa");
      expect(loaded.runners.futureRunnerField).toBe("keep-me");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
