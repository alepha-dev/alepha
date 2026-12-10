import { type Infer, z } from "alepha";

/**
 * How a host's HTTP apps reach the world (#E200): `none` is Bay on 80 and
 * 443 with its own certificates, `cloudflare` is a Cloudflare Tunnel Lore
 * creates and Bay runs.
 */
export const HOST_FRONT_DOORS = ["none", "cloudflare"] as const;

export type HostFrontDoorMode = (typeof HOST_FRONT_DOORS)[number];

/**
 * Whether a front-door host still serves 80 and 443 beside its tunnel
 * (#Q4874): `open` until every domain is adopted or the owner closes them,
 * then `closed`, HTTP through the tunnel only.
 */
export const HOST_PUBLIC_LISTENERS = ["open", "closed"] as const;

export type HostPublicListeners = (typeof HOST_PUBLIC_LISTENERS)[number];

/**
 * The front door on `welcome` and `config`, wire format v1 (#Q4856).
 *
 * ⚠️ No secret, ever: Bay caches the welcome frame in
 * `connector-welcome.json` and `bay connector show` prints it. The tunnel
 * token travels in its own frame, {@link hostFrontDoorTokenFrameSchema}.
 * Absent from an older Lore, which Bay reads as `none`.
 */
export const hostWelcomeFrontDoorSchema = z.object({
  mode: z.enum(HOST_FRONT_DOORS),
  tunnelId: z.string().max(64).optional(),
  publicListeners: z.enum(HOST_PUBLIC_LISTENERS).optional(),
  /**
   * The domains the front door adopted (#Q4873): Bay holds no certificate
   * for them, and stops renewing the one it held (#Q4874).
   */
  domains: z.array(z.string().max(253)).max(200).optional(),
});

export type HostWelcomeFrontDoor = Infer<typeof hostWelcomeFrontDoorSchema>;

/**
 * The tunnel token, in a frame of its own (#Q4856). Bay writes it to a
 * token file only `cloudflared`'s user can read, in a directory only root
 * can open, and nowhere else: never the welcome cache, a log or an error. It rides the TLS websocket
 * like every other secret Lore sends a machine; there is no second sealing.
 *
 * Sent after every `welcome` of a `cloudflare` host, and again on a
 * rotation: Bay restarts its replicas only when the token changed. Answered
 * by {@link hostFrontDoorAckFrameSchema}. An older Bay ignores the type.
 */
export const hostFrontDoorTokenFrameSchema = z.object({
  type: z.literal("frontdoor-token"),
  id: z.uuid(),
  tunnelId: z.string().max(64),
  token: z.string().min(1).max(4096),
});

export type HostFrontDoorTokenFrame = Infer<
  typeof hostFrontDoorTokenFrameSchema
>;

/**
 * Bay's answer to a token frame: `done` once its token file holds it,
 * `failed` with a reason that never quotes the token.
 */
export const hostFrontDoorAckFrameSchema = z.object({
  type: z.literal("frontdoor-ack"),
  id: z.uuid(),
  tunnelId: z.string().max(64).optional(),
  status: z.enum(["done", "failed"]),
  reason: z.string().max(2000).optional(),
});

export type HostFrontDoorAckFrame = Infer<typeof hostFrontDoorAckFrameSchema>;

/**
 * The front door as the machine reports it, on the inventory's host block
 * (#Q4856).
 *
 * `supported` is true only when Bay runs on Linux, as root, with Docker
 * reachable and the `nft` binary present; otherwise `unsupported` names the
 * first condition that failed. Lore refuses to turn the front door on, and
 * writes no DNS, for a host that does not report support, and writes no DNS
 * either while no replica is ready.
 *
 * Bounded strings rather than enums for `mode` and `publicListeners`, as
 * `upgradeMode` is: a value a later Bay adds must not make Lore refuse the
 * whole inventory.
 */
export const hostInventoryFrontDoorSchema = z.object({
  supported: z.boolean(),
  unsupported: z.string().max(200).optional(),
  mode: z.string().max(20).optional(),
  tunnelId: z.string().max(64).optional(),
  /**
   * A token file is in place for `tunnelId`; never the token.
   */
  token: z.boolean().optional(),
  replicas: z.integer().min(0).max(16).optional(),
  replicasReady: z.integer().min(0).max(16).optional(),
  connections: z.integer().min(0).max(1000).optional(),
  lastError: z.string().max(2000).optional(),
  publicListeners: z.string().max(20).optional(),
});

export type HostInventoryFrontDoor = Infer<typeof hostInventoryFrontDoorSchema>;
