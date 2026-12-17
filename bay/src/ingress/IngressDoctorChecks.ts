import { join } from "node:path";

import { $env, $hook, $inject, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { HttpClient } from "alepha/server";

import { INGRESS_HEADER } from "../apps/AppProxy.ts";
import {
  containerName,
  DockerClient,
  dockerSocket,
} from "../apps/DockerClient.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { BayDoctor } from "../core/BayDoctor.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { ADMIN_SOCKET_MOUNT, CADDY_KEY, caddyDirs } from "./caddy.ts";
import {
  FRONT_DOOR,
  FRONT_DOOR_PORT,
  NFT_TABLE,
  nftInstalled,
  UFW_ALLOW,
} from "./frontDoor.ts";
import { HostCommands } from "./HostCommands.ts";
import type { IngressReport } from "./IngressSupervisor.ts";

/** A certificate this close to expiry is worth a warning. */
const CERT_WARN_DAYS = 14;

/**
 * `bay doctor`'s ingress checks: the mode and what the daemon last
 * reported of it (`state.json`), then the mode's own proof: for cloudflare
 * the nftables table and the front-door listener answering with Bay's
 * mark; for caddy its container and admin socket, and certificates near
 * expiry. A Bay with no Lore link is told cloudflare needs one.
 */
export class IngressDoctorChecks {
  protected readonly doctor = $inject(BayDoctor);
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly paths = $inject(BayPaths);
  protected readonly host = $inject(HostCommands);
  protected readonly http = $inject(HttpClient);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly env = $env(
    z.object({
      DOCKER_HOST: z.text().optional(),
    }),
  );

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.doctor.register({
        name: "apps.ingress",
        docs: "installation#ingress",
        module: "ingress",
        run: async (context) => {
          const paths = this.paths.forDoctor(context);
          const config = await this.config.ensure(paths.config);
          if (!config.apps.enabled)
            return { status: "skip", detail: "apps is off" };
          if (this.config.platform !== "linux")
            return { status: "skip", detail: "the ingress runs on Linux only" };
          const state = await this.state.load(paths.state);
          const report = state.ingress as Partial<IngressReport>;
          const ingress = config.apps.ingress;
          const root = config.apps.dataDir ?? paths.dataDir;

          if (ingress.mode === "none") {
            const exposed = config.apps.proxy.bind !== "127.0.0.1";
            return {
              status: "warn",
              detail: exposed
                ? `no ingress: the proxy answers on ${config.apps.proxy.bind}:${config.apps.proxy.port} in plain HTTP`
                : "no ingress: apps answer on 127.0.0.1 only. bay set apps:ingress:mode caddy and apps:ingress:caddy:acmeEmail <you@example.com> for HTTPS on :80/:443",
            };
          }

          if (ingress.mode === "cloudflare") {
            if (!ingress.cloudflare.tunnelToken)
              return {
                status: "fail",
                detail: config.lore.url
                  ? "cloudflare ingress without a tunnel token: set the machine's ingress in Lore with a Cloudflare Account (lore machine ingress set <machine> --mode cloudflare --account <id>)"
                  : "cloudflare ingress needs a Cloudflare Account in Lore, and this Bay has no Lore link: use caddy instead (bay set apps:ingress:mode caddy), or enrol it in Lore",
              };
            if (this.host.installed("nft")) {
              const listing = await this.host.run([
                "nft",
                "list",
                "table",
                "inet",
                NFT_TABLE,
              ]);
              if (listing.code !== 0 || !nftInstalled(listing.output))
                return {
                  status: "fail",
                  detail: `the nftables table inet ${NFT_TABLE} confining the tunnel replicas is missing: restart Bay (bay restart)`,
                };
            } else {
              return {
                status: "fail",
                detail:
                  "nft is not installed: the tunnel replicas cannot be confined, so none runs (apt install nftables)",
              };
            }
            const listener = await this.reach(
              `http://${FRONT_DOOR.gateway}:${FRONT_DOOR_PORT}/`,
            );
            if (!listener)
              return {
                status: "fail",
                detail: `the front-door listener ${FRONT_DOOR.gateway}:${FRONT_DOOR_PORT} does not answer with Bay's mark`,
              };
            const ready = (report.replicas ?? []).filter((r) => r.ready).length;
            const total = ingress.cloudflare.replicas;
            if (ready === 0)
              return {
                status: "fail",
                detail: `no tunnel replica is connected to Cloudflare${report.error ? `: ${report.error}` : ""}`,
              };
            const ufw = this.host.installed("ufw")
              ? ""
              : `; with another firewall, allow the bridge to the listener (${UFW_ALLOW})`;
            return {
              status: ready < total ? "warn" : "ok",
              detail: `cloudflare: ${ready} of ${total} replicas connected, the listener answers${ufw}`,
            };
          }

          // caddy
          const docker = new DockerClient(
            dockerSocket(this.env.DOCKER_HOST),
            this.http,
          );
          const running = await docker
            .running(containerName(CADDY_KEY))
            .catch(() => false);
          if (!running)
            return {
              status: "fail",
              detail: `Caddy is not running${report.error ? `: ${report.error}` : ""}; is something else on :${ingress.caddy.httpPort} or :${ingress.caddy.httpsPort}?`,
            };
          const admin = join(
            caddyDirs(root).admin,
            ADMIN_SOCKET_MOUNT.split("/").pop()!,
          );
          const answered = await this.http
            .fetchRaw("http://caddy/config/", {
              unix: admin,
              timeout: 3000,
            })
            .then(async (r) => {
              await r.body?.cancel().catch(() => {});
              return r.ok;
            })
            .catch(() => false);
          if (!answered)
            return {
              status: "fail",
              detail: "Caddy runs but its admin socket does not answer",
            };
          const soon = (report.certs ?? []).filter(
            (cert) =>
              new Date(cert.notAfter).getTime() - this.dateTime.nowMillis() <
              CERT_WARN_DAYS * 86_400_000,
          );
          if (soon.length)
            return {
              status: "warn",
              detail: `certificates expiring within ${CERT_WARN_DAYS} days: ${soon.map((c) => `${c.domain} (${c.notAfter.slice(0, 10)})`).join(", ")}`,
            };
          if (!ingress.caddy.acmeEmail)
            return {
              status: "warn",
              detail:
                "Caddy runs with no ACME email: the CA cannot warn you of a problem (bay set apps:ingress:caddy:acmeEmail <you@example.com>)",
            };
          return {
            status: "ok",
            detail: `caddy: ${report.domains ?? 0} domain(s), ${(report.certs ?? []).length} certificate(s)`,
          };
        },
      });
    },
  });

  /** Whether `url` answers with Bay's ingress mark. */
  protected async reach(url: string): Promise<boolean> {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      await response.arrayBuffer();
      return response.headers.get(INGRESS_HEADER) === "1";
    } catch {
      return false;
    }
  }
}
