import { X509Certificate } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ContainerSpec } from "../apps/DockerClient.ts";

/** `caddy:2.10`, pinned by digest (amd64 and arm64). */
export const CADDY_IMAGE =
  "caddy:2.10@sha256:c3d7ee5d2b11f9dc54f947f68a734c84e9c9666c92c88a7f30b9cba5da182adb";

export const CADDY_KEY = "_ingress/caddy";

/** Let's Encrypt's production directory, Caddy's own default. */
export const LETS_ENCRYPT = "https://acme-v02.api.letsencrypt.org/directory";

/** Where, under `apps.dataDir`, Caddy keeps what it owns. */
export interface CaddyDirs {
  /** Mounted read-only at /etc/caddy: the Caddyfile Bay writes. */
  config: string;
  /**
   * Mounted at /data: certificates and ACME accounts, one folder per CA
   * (`caddy/certificates/<ca>/<name>/`), so switching CA keeps both sets.
   * Bay reads it, read-only, for a stack's raw TCP+TLS.
   */
  data: string;
  /** Mounted at /config: Caddy's autosave. */
  state: string;
  /** Mounted at /run/caddy-admin: the admin API's unix socket, nothing on TCP. */
  admin: string;
}

export const caddyDirs = (root: string): CaddyDirs => ({
  config: join(root, "ingress", "caddy", "etc"),
  data: join(root, "ingress", "caddy", "data"),
  state: join(root, "ingress", "caddy", "config"),
  admin: join(root, "ingress", "caddy", "admin"),
});

export const ADMIN_SOCKET_MOUNT = "/run/caddy-admin/admin.sock";

/**
 * The edge headers Caddy removes from every request, as Caddy's header
 * patterns: what `isEdgeHeader` in `AppProxy.ts` drops from an untrusted peer.
 */
export const EDGE_HEADER_PATTERNS = [
  "Cf-*",
  "True-Client-Ip",
  "X-Vercel-Ip-*",
  "Cloudfront-Viewer-*",
];

export interface CaddyOptions {
  domains: string[];
  /** Bay's proxy, which Caddy reaches on the host's loopback. */
  upstream: string;
  acmeEmail?: string;
  acmeCa?: string;
  httpPort: number;
  httpsPort: number;
}

/**
 * The Caddyfile: one site block for every domain an app answers on, each
 * forwarded to Bay's proxy, which routes by Host. `lb_try_duration` holds a
 * request up to 5 s while the proxy restarts (a Bay upgrade's handoff), so
 * it waits instead of failing. HTTP/3 on, the admin API on a unix socket
 * only. With no domain, Caddy still runs and answers nothing.
 *
 * Every edge header a visitor sends (`Cf-*`, `True-Client-Ip`, the Vercel
 * and CloudFront viewer headers) is removed before proxying, and
 * `Cf-Connecting-Ip` is set to the peer Caddy saw (#Q5194). Bay trusts
 * loopback, so it keeps that header and names it in `X-Forwarded-For`: the
 * app reads the real client, never one the visitor chose.
 */
export const caddyfile = (options: CaddyOptions): string => {
  const global = [
    `\tadmin unix/${ADMIN_SOCKET_MOUNT}`,
    ...(options.acmeEmail ? [`\temail ${options.acmeEmail}`] : []),
    ...(options.acmeCa ? [`\tacme_ca ${options.acmeCa}`] : []),
    `\thttp_port ${options.httpPort}`,
    `\thttps_port ${options.httpsPort}`,
    "\tservers {",
    "\t\tprotocols h1 h2 h3",
    "\t}",
  ];
  const domains = [...new Set(options.domains.map((d) => d.toLowerCase()))]
    .filter((d) => /^[a-z0-9.-]+$/.test(d))
    .sort();
  const sites = domains.length
    ? [
        `${domains.join(", ")} {`,
        "\tencode zstd gzip",
        ...EDGE_HEADER_PATTERNS.map((it) => `\trequest_header -${it}`),
        `\treverse_proxy ${options.upstream} {`,
        "\t\theader_up Cf-Connecting-Ip {remote_host}",
        "\t\tlb_try_duration 5s",
        "\t\tlb_try_interval 250ms",
        "\t}",
        "}",
      ]
    : [];
  return ["{", ...global, "}", "", ...sites, ""].join("\n");
};

/**
 * The managed Caddy: on the host's network, so it binds :80 and :443 (UDP
 * too, for HTTP/3) and reaches the proxy on loopback. Hardened like an app:
 * every capability dropped but `NET_BIND_SERVICE`, a read-only root, a
 * memory ceiling. Docker restarts it: it reaches nothing Bay must confine.
 *
 * Its memory, measured on this pin (#Q4952): 17 MiB idle, 19 MiB after
 * 3,000 TLS requests 50 at a time over three sites. The 256 MiB ceiling is
 * a quarter of a 1 GB host and an order of magnitude above what it uses.
 */
export const caddySpec = (
  dirs: CaddyDirs,
  serial: string,
  image = CADDY_IMAGE,
): ContainerSpec => ({
  key: CADDY_KEY,
  image,
  cmd: ["caddy", "run", "--config", "/etc/caddy/Caddyfile"],
  env: { BAY_CADDY_SERIAL: serial, XDG_DATA_HOME: "/data" },
  mounts: [
    { source: dirs.config, target: "/etc/caddy", readOnly: true },
    { source: dirs.data, target: "/data" },
    { source: dirs.state, target: "/config" },
    { source: dirs.admin, target: "/run/caddy-admin" },
  ],
  hostNetwork: true,
  dropCapabilities: true,
  addCapabilities: ["NET_BIND_SERVICE"],
  readOnlyRootfs: true,
  memoryBytes: 256 * 1024 * 1024,
  pidsLimit: 512,
  stopGraceSeconds: 20,
});

/** One managed certificate and when it expires. */
export interface CertExpiry {
  domain: string;
  issuer: string;
  notAfter: string;
}

/**
 * Every certificate Caddy holds, newest per domain: read off its data
 * folder (`caddy/certificates/<ca>/<domain>/<domain>.crt`), never asked of
 * Caddy, so the answer holds while Caddy restarts.
 */
export const certExpiries = (dataDir: string): CertExpiry[] => {
  const root = join(dataDir, "caddy", "certificates");
  if (!existsSync(root)) return [];
  const best = new Map<string, CertExpiry>();
  for (const ca of readdirSync(root)) {
    const caDir = join(root, ca);
    let names: string[];
    try {
      names = readdirSync(caDir);
    } catch {
      continue;
    }
    for (const name of names) {
      const file = join(caDir, name, `${name}.crt`);
      if (!existsSync(file)) continue;
      try {
        const cert = new X509Certificate(readFileSync(file));
        const notAfter = new Date(cert.validTo).toISOString();
        const seen = best.get(name);
        if (!seen || seen.notAfter < notAfter)
          best.set(name, { domain: name, issuer: ca, notAfter });
      } catch {}
    }
  }
  return [...best.values()].sort((a, b) => a.domain.localeCompare(b.domain));
};

/**
 * The certificate Caddy holds for `domain`, newest of every CA: what a
 * stack's TCP+TLS listener serves. Read off Caddy's data folder, so a
 * renewal is picked up by reading again.
 */
export const caddyCertFor = (
  dataDir: string,
  domain: string,
):
  | { cert: string; key: string; notAfter: string; file: string }
  | undefined => {
  const root = join(dataDir, "caddy", "certificates");
  if (!existsSync(root)) return undefined;
  let best:
    | { cert: string; key: string; notAfter: string; file: string }
    | undefined;
  for (const ca of readdirSync(root)) {
    const file = join(root, ca, domain, `${domain}.crt`);
    const keyFile = join(root, ca, domain, `${domain}.key`);
    if (!existsSync(file) || !existsSync(keyFile)) continue;
    try {
      const cert = readFileSync(file, "utf8");
      const notAfter = new Date(
        new X509Certificate(cert).validTo,
      ).toISOString();
      if (!best || best.notAfter < notAfter)
        best = { cert, key: readFileSync(keyFile, "utf8"), notAfter, file };
    } catch {}
  }
  return best;
};
