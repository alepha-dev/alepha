import { createHash } from "node:crypto";

import type { ContainerSpec, NetworkSpec } from "../apps/DockerClient.ts";

/**
 * Where a Cloudflare Tunnel meets Bay, the `cloudflare` ingress.
 *
 * `cloudflared` runs in Docker on a network of its own and forwards plain
 * HTTP to one listener of Bay's proxy, bound to that network's gateway. The
 * names and addresses are fixed, so the nftables table confining the
 * replicas, the listener and the tunnel's ingress (written by Lore) all name
 * the same things:
 *
 *     network   bay-frontdoor   (Docker bridge, IPv6 off)
 *     bridge    bay-cfd0        (the Linux interface, matched by nftables)
 *     subnet    10.254.254.0/29
 *     gateway   10.254.254.1    (the front-door listener, port 7880)
 *
 * 10.254.254.0/29 rather than a 172.x or 192.168.x block: Docker's default
 * address pools hand those out to every Compose project.
 */
export const FRONT_DOOR: NetworkSpec = {
  name: "bay-frontdoor",
  bridge: "bay-cfd0",
  subnet: "10.254.254.0/29",
  gateway: "10.254.254.1",
};

export const FRONT_DOOR_PORT = 7880;

/** What Lore writes as the tunnel's service: the front-door listener. */
export const FRONT_DOOR_ORIGIN = `http://${FRONT_DOOR.gateway}:${FRONT_DOOR_PORT}`;

/** The nftables table Bay owns, `inet bay_frontdoor`. */
export const NFT_TABLE = "bay_frontdoor";

/** The resolvers the replicas are pinned to, the only ones they reach. */
export const RESOLVERS = ["1.1.1.1", "1.0.0.1"];

/** Where `cloudflared` reaches Cloudflare's edge, UDP (QUIC) and TCP. */
export const EDGE_PORT = 7844;

/**
 * The IPv4 destinations a replica may never reach, even on an allowed
 * port: RFC 1918, loopback, link-local, CGNAT, and the unspecified,
 * benchmark, multicast and reserved blocks.
 */
export const PRIVATE_RANGES = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/4",
  "240.0.0.0/4",
];

/**
 * The table as `nft -f -` reads it, replacing the whole table atomically
 * (the leading `add` then `delete` makes it apply whether it exists or not).
 *
 * A tunnel's ingress is written by whoever holds the Cloudflare token, not
 * by Bay: were the replicas free to reach anything, a compromised token
 * could route a hostname to `ssh://localhost:22`, an app's loopback port or
 * the LAN. So traffic from the bridge reaches three things only: the
 * front-door listener (input hook), Cloudflare's edge on 7844 at public
 * addresses (forward hook), and the two pinned resolvers on 53. A drop in
 * any base chain is final whatever Docker's own rules accept, so Docker's
 * chains are never edited.
 */
export const nftRuleset = (): string => {
  const bridge = FRONT_DOOR.bridge;
  return [
    `add table inet ${NFT_TABLE}`,
    `delete table inet ${NFT_TABLE}`,
    `table inet ${NFT_TABLE} {`,
    "\tchain input {",
    "\t\ttype filter hook input priority -10; policy accept;",
    `\t\tiifname "${bridge}" ct state established,related accept`,
    `\t\tiifname "${bridge}" ip daddr ${FRONT_DOOR.gateway} tcp dport ${FRONT_DOOR_PORT} accept`,
    `\t\tiifname "${bridge}" drop`,
    "\t}",
    "\tchain forward {",
    "\t\ttype filter hook forward priority -10; policy accept;",
    `\t\tiifname "${bridge}" ct state established,related accept`,
    `\t\tiifname "${bridge}" ip daddr { ${RESOLVERS.join(", ")} } meta l4proto { tcp, udp } th dport 53 accept`,
    `\t\tiifname "${bridge}" ip daddr { ${PRIVATE_RANGES.join(", ")} } drop`,
    `\t\tiifname "${bridge}" meta nfproto ipv4 meta l4proto { tcp, udp } th dport ${EDGE_PORT} accept`,
    `\t\tiifname "${bridge}" drop`,
    `\t\toifname "${bridge}" ct state established,related accept`,
    `\t\toifname "${bridge}" drop`,
    "\t}",
    "}",
    "",
  ].join("\n");
};

/** Deletes the table, whether it exists or not. */
export const nftRemoval = (): string =>
  `add table inet ${NFT_TABLE}\ndelete table inet ${NFT_TABLE}\n`;

/** Whether `nft list table` output is Bay's table with its drops. */
export const nftInstalled = (listing: string): boolean =>
  listing.includes(`iifname "${FRONT_DOOR.bridge}"`) &&
  listing.includes("drop");

/**
 * The one ufw rule a ufw host needs: its INPUT chain has a drop policy and
 * knows nothing of the bridge, so without it every request through the
 * tunnel hangs. `ufw allow` and `ufw delete allow` both read it.
 */
export const ufwRule = (): string[] => [
  "in",
  "on",
  FRONT_DOOR.bridge,
  "to",
  FRONT_DOOR.gateway,
  "port",
  String(FRONT_DOOR_PORT),
  "proto",
  "tcp",
];

export const UFW_ALLOW = `sudo ufw allow ${ufwRule().join(" ")}`;

/** `cloudflare/cloudflared`, pinned by digest (amd64 and arm64). */
export const CLOUDFLARED_IMAGE =
  "cloudflare/cloudflared:latest@sha256:cfe98613e211b393c5dd7dfd7adc4d302a16d87d7601b5f193edf343cc1e0254";

/** Where each replica serves `/ready` and `/metrics`, on its own address. */
export const REPLICA_METRICS_PORT = 20241;

/** The distroless `nonroot` user the image runs as. */
export const REPLICA_UID = 65532;

export const TOKEN_DIR_MOUNT = "/run/cloudflared";
export const TOKEN_FILE = "token";

/** The instance key of replica `i` (1-based); `_` keeps it clear of apps. */
export const replicaKey = (i: number): string => `_ingress/cloudflared-${i}`;

/** Replica `i`'s fixed address on the front-door network. */
export const replicaAddress = (i: number): string => `10.254.254.${1 + i}`;

/** The peers the front-door listener trusts: every replica's address. */
export const replicaAddresses = (count: number): string[] =>
  Array.from({ length: count }, (_, i) => replicaAddress(i + 1));

/**
 * A token's serial: the first 12 hex characters of its SHA-256. The one
 * trace of the token in a replica's spec, so a rotated token changes the
 * spec and the replicas are recreated, one at a time.
 */
export const tokenSerial = (token: string): string =>
  createHash("sha256").update(token).digest("hex").slice(0, 12);

/**
 * Replica `i`: the token from a read-only mount of its directory (never an
 * environment variable or an argument, which `docker inspect` and /proc
 * show; the directory, not the file, so a token replaced by a rename
 * reaches a restarted replica), no capability, a read-only root, a memory
 * ceiling, a fixed address with pinned DNS. Never restarted by Docker on its
 * own: after a reboot dockerd would start it before Bay applies the
 * nftables table, and it would run unconfined. Bay starts and restarts it.
 */
export const replicaSpec = (
  i: number,
  tokenDir: string,
  serial: string,
  image = CLOUDFLARED_IMAGE,
): ContainerSpec => ({
  key: replicaKey(i),
  image,
  cmd: [
    "tunnel",
    "--no-autoupdate",
    "--metrics",
    `0.0.0.0:${REPLICA_METRICS_PORT}`,
    "run",
    "--token-file",
    `${TOKEN_DIR_MOUNT}/${TOKEN_FILE}`,
  ],
  env: { BAY_TOKEN_SERIAL: serial },
  mounts: [{ source: tokenDir, target: TOKEN_DIR_MOUNT, readOnly: true }],
  network: FRONT_DOOR.name,
  ipv4Address: replicaAddress(i),
  dns: RESOLVERS,
  user: `${REPLICA_UID}:${REPLICA_UID}`,
  dropCapabilities: true,
  readOnlyRootfs: true,
  memoryBytes: 256 * 1024 * 1024,
  pidsLimit: 256,
  stopGraceSeconds: 35,
  noRestart: true,
});

/** What one replica's `/ready` says: 200 with `readyConnections`, else 503. */
export interface Readiness {
  ready: boolean;
  connections: number;
  error?: string;
}

export const parseReady = (status: number, body: unknown): Readiness => {
  const connections =
    typeof (body as { readyConnections?: unknown })?.readyConnections ===
    "number"
      ? (body as { readyConnections: number }).readyConnections
      : 0;
  if (status !== 200)
    return { ready: false, connections, error: `not ready (${status})` };
  return { ready: connections > 0, connections };
};
