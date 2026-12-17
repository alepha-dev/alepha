import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname } from "node:path";

import { AlephaError } from "alepha";

/**
 * Default permission mode for a server-bound Unix domain socket (`0600`:
 * owner read/write only).
 */
export const DEFAULT_UNIX_SOCKET_MODE = 0o600;

/**
 * Maximum UTF-8 byte length of a Unix socket path (`sun_path`, minus the
 * trailing NUL byte). Linux allows 107 bytes; macOS and BSDs allow 103.
 */
export const UNIX_SOCKET_PATH_LIMIT =
  process.platform === "darwin" ||
  process.platform === "freebsd" ||
  process.platform === "openbsd" ||
  process.platform === "netbsd"
    ? 103
    : 107;

/**
 * Verify that `socketPath` is non-empty and fits within the OS `sun_path`
 * limit before attempting to bind it.
 */
export function validateUnixSocketPath(socketPath: string): void {
  if (!socketPath) {
    throw new AlephaError("Unix socket path cannot be empty.");
  }

  const bytes = Buffer.byteLength(socketPath);
  if (bytes > UNIX_SOCKET_PATH_LIMIT) {
    throw new AlephaError(
      `Unix socket path "${socketPath}" is ${bytes} bytes, exceeding the ${UNIX_SOCKET_PATH_LIMIT}-byte OS sun_path limit.`,
    );
  }
}

/**
 * Parse an octal file mode string (for example `"0600"`, `"660"`, `"0o660"`)
 * into a numeric permission bitmask, defaulting to `0o600`.
 */
export function parseUnixSocketMode(mode?: string): number {
  if (mode === undefined || mode.trim() === "") {
    return DEFAULT_UNIX_SOCKET_MODE;
  }

  const trimmed = mode.trim();
  const match = /^(?:0o)?([0-7]{3,4})$/i.exec(trimmed);
  if (!match) {
    throw new AlephaError(
      `Invalid SERVER_UNIX_MODE "${mode}": expected an octal permission mode such as "0600" or "0660".`,
    );
  }

  return Number.parseInt(match[1], 8);
}

/**
 * Prepare `socketPath` for listening:
 *
 * 1. Validate `sun_path` byte length.
 * 2. Ensure its parent directory exists.
 * 3. If an entry already exists at `socketPath`, probe it with
 *    `net.createConnection`:
 *    - If a live process accepts the connection, fail with `EADDRINUSE`
 *      without unlinking the socket.
 *    - If the connection fails with `ECONNREFUSED`, the socket is stale and
 *      is unlinked.
 *    - If the existing path is not a socket, fail with `EADDRINUSE` without
 *      touching it.
 */
export async function prepareUnixSocket(socketPath: string): Promise<void> {
  validateUnixSocketPath(socketPath);
  await mkdir(dirname(socketPath), { recursive: true });

  let stat: Awaited<ReturnType<typeof lstat>>;
  try {
    stat = await lstat(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return;
    }
    throw error;
  }

  if (!stat.isSocket()) {
    throw Object.assign(
      new AlephaError(
        `Cannot bind Unix socket at "${socketPath}": path already exists and is not a socket.`,
      ),
      { code: "EADDRINUSE" },
    );
  }

  const state = await probeUnixSocket(socketPath);
  if (state === "live") {
    throw Object.assign(
      new AlephaError(
        `Unix socket "${socketPath}" is already in use: another process is listening on it. ` +
          `Stop it, or set SERVER_UNIX to another path.`,
      ),
      { code: "EADDRINUSE" },
    );
  }

  if (state === "stale") {
    await unlinkUnixSocket(socketPath);
  }
}

/**
 * Probe an existing Unix socket path to distinguish a live listener from a
 * stale socket file left behind by a crashed process.
 */
async function probeUnixSocket(
  socketPath: string,
): Promise<"live" | "stale" | "missing"> {
  return await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      fn();
    };

    const socket = createConnection(socketPath);

    socket.once("connect", () => {
      socket.destroy();
      finish(() => resolve("live"));
    });

    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (error.code === "ECONNREFUSED") {
        finish(() => resolve("stale"));
        return;
      }
      if (error.code === "ENOENT") {
        finish(() => resolve("missing"));
        return;
      }
      finish(() => reject(error));
    });
  });
}

/**
 * Apply file permission `mode` to a bound Unix domain socket.
 */
export async function chmodUnixSocket(
  socketPath: string,
  mode: number,
): Promise<void> {
  await chmod(socketPath, mode);
}

/**
 * Remove a Unix domain socket file, ignoring `ENOENT`.
 */
export async function unlinkUnixSocket(socketPath: string): Promise<void> {
  try {
    await unlink(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw error;
    }
  }
}
